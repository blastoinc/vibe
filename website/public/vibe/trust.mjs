import { action } from "./ui.mjs";
import { t } from "./i18n.mjs";
import { browserLanguage, localeFor } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";

const language = browserLanguage();
const label = (key, values) => t("trust." + key, language, values);
const number = new Intl.NumberFormat(localeFor(language), { maximumFractionDigits: 6 }).format;
const date = value => value && formatDateTime(value, language);
const percent = new Intl.NumberFormat(localeFor(language), { style: "percent" }).format;
const join = (...fields) => fields.filter(Boolean).join(" · ");
const id = encodeURIComponent;
// Mirrors the codes of trustCatalog in blasto/trust.blasto. ai/test-trust.mjs keeps both equal.
export const trustCodes = ["invalid_request", "unauthorized", "forbidden", "carplay_forbidden", "invalid_lease",
  "not_found", "approval_required", "approval_invalid", "paused", "breaker_open", "undo_unavailable",
  "cap_exceeded", "unavailable"];
let refresh;

function node(tag, ...children) {
  const item = document.createElement(tag);
  item.append(...children);
  return item;
}
function button(key, click) {
  const item = node("button", label(key));
  item.type = "button";
  item.onclick = click;
  return item;
}
function field(key, required = false) {
  const input = node("input");
  input.placeholder = label(key);
  input.setAttribute("aria-label", input.placeholder);
  input.required = required;
  return input;
}
function preview(value) {
  return node("pre", JSON.stringify(value, (key, item) => {
    if (typeof item === "number") return number(item);
    if (typeof item === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(item)) return date(item);
    return item;
  }, 2));
}
function message(code) {
  try { return label(code); } catch { return label("unavailable"); }
}
function limits(rows = []) {
  return rows.map(row => node("p", join(label(row.scope), row.bot_id, label(row.period), label(row.metric),
    row.threshold && percent(row.threshold / 100), number(row.used) + " / " +
      (row.limit == null ? "∞" : number(row.limit)))));
}

async function api(path, data) {
  const response = await fetch("/api/trust/" + path, data && { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  if (response.ok && response.headers.get("content-type")?.startsWith("text/csv")) return response.blob();
  const result = await response.json();
  if (!response.ok || !result.ok || result.api_version !== "v1") throw result;
  return result;
}

function review(item, retry) {
  const dialog = node("dialog");
  dialog.className = "trust";
  const status = node("p");
  return new Promise((resolve, reject) => {
    dialog.onclose = () => {
      dialog.remove();
      reject(Object.assign(Error(label("cancelled")), { trust: true }));
    };
    async function decide(verb) {
      dialog.querySelectorAll("button").forEach(b => b.disabled = true);
      try {
        const result = await api("approvals/" + id(item.id) + "/" + verb, {});
        if (dialog.open && verb === "approve" && result.approval.status === "approved") {
          resolve(retry(item.id));
        }
        refresh?.();
        dialog.close();
      } catch (error) {
        status.textContent = message(error.code);
        dialog.querySelector("button:last-child").disabled = false;
      }
    }
    dialog.append(node("h2", label("approval_required")), node("p", join(item.action, label(item.risk_tier), item.bot_id)),
      preview(item.preview), status, button("run", () => decide("approve")),
      button("deny", () => decide("deny")), button("close", () => dialog.close()));
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Only retry a frozen request on explicit consent. Never retry a timeout or a failed dispatch.
export async function guardedFetch(url, options, retried = false) {
  const response = await fetch(url, options);
  if (response.ok) return response;
  const data = await response.clone().json().catch(() => ({}));
  const code = data.code || data.error?.code;
  // Other refusals, such as those of Core Safety, are not trust decisions. The caller shows their text.
  if (!trustCodes.includes(code) || !(data.api_version === "v1" || data.trust)) return response;
  refresh?.();
  if (!retried && code === "approval_required" && data.approval?.status === "pending" &&
      (options?.body || options?.method === "DELETE")) {
    return review(data.approval, approval_id => guardedFetch(url, { ...options,
      body: JSON.stringify({ ...JSON.parse(options.body || "{}"), approval_id }) }, true));
  }
  const details = limits(data.alerts?.length ? data.alerts : data.headroom);
  const notice = join(message(code), data.metric && label(data.metric), ...details.map(row => row.textContent));
  throw Object.assign(Error(notice), { trust: true, code });
}

export async function mountTrust(info) {
  info ??= await fetch("/api/capabilities").then(r => r.json()).catch(() => null);
  const flags = info?.capabilities?.trust_guardrails ?? info?.trust_guardrails;
  if (flags?.api_version !== "v1" || flags.base !== "/api/trust" || refresh) return;
  if (!["kill_switch", "circuit_breakers", "approvals", "hard_caps", "dry_run", "audit"].some(k => flags[k])) return;
  document.querySelector("#guide")?.append(node("p", label("setup")));
  const entry = button("title", () => {
    dialog.showModal();
    refresh();
  });
  const status = node("p");
  status.setAttribute("role", "status");
  const dialog = node("dialog", button("close", () => dialog.close()), node("h2", label("title")), status);
  dialog.className = "trust";
  dialog.lang = language;
  entry.id = "trust-entry";
  (document.querySelector(".blasto-topbar-nav .app-actions") || document.querySelector(".app-actions") || document.querySelector(".blasto-topbar-nav") || document.querySelector("header")).append(entry);
  document.body.append(dialog);
  const polls = [];
  let generation = 0;
  function poll(path, render) {
    polls.push(async () => {
      const current = generation;
      const data = await api(typeof path === "function" ? path() : path);
      return current === generation ? render(data) : 0;
    });
  }
  function section(title) {
    const box = node("div");
    dialog.append(node("h3", label(title)), box);
    return box;
  }
  async function run(control, work) {
    status.replaceChildren();
    // Keep the redacted error and explicit confirmation flow for guarded changes.
    return action(control, work, {
      errorBox: node("div"),
      onError: error => status.replaceChildren(message(error.code), ...limits(error.alerts || error.headroom)),
    });
  }
  function command(key, path, body = {}) {
    return button(key, event => {
      const input = { ...body };
      if (key === "reset" || key === "resume") {
        const reason = prompt(label("reason"))?.trim();
        if (!reason) return;
        input.reason = reason;
      }
      const control = event.currentTarget;
      run(control, async () => {
        await api(path, input);
        if (key === "undo") control.remove();
        status.textContent = label("done");
        await refresh();
      });
    });
  }
  function form(box, key, fields, submit) {
    const send = node("button", label(key));
    const row = node("form", ...fields, send);
    row.onsubmit = event => {
      event.preventDefault();
      run(send, submit);
    };
    box.append(row);
  }
  if (flags.kill_switch) {
    const box = section("kill");
    const scope = node("select");
    scope.setAttribute("aria-label", label("scope"));
    for (const key of ["user", "bot", "store", "org"]) scope.add(new Option(label(key), key));
    const target = field("scopeId");
    scope.onchange = () => {
      target.hidden = scope.value === "user";
      target.required = !target.hidden;
      target.value = "";
    };
    scope.onchange();
    form(box, "stop", [scope, target], async () => {
      const input = { scope: scope.value };
      if (!target.hidden) input.scope_id = target.value.trim();
      const { drained } = await api("kill-switch/pause", input);
      status.textContent = label("drained", { jobs: number(drained.jobs),
        approvals: number(drained.approvals), leases: number(drained.leases) });
      await refresh();
    });
    box.querySelector("button").className = "emergency";
    const list = node("div");
    box.append(list);
    poll("kill-switch", ({ stops }) => {
      list.replaceChildren(...stops.map(stop => {
        const input = { scope: stop.scope };
        if (["bot", "store", "org"].includes(stop.scope)) input.scope_id = stop.scope_id;
        const row = node("p", join(label(stop.scope), input.scope_id, date(stop.at), stop.reason));
        if (["bot", "store", "org", "user"].includes(stop.scope)) row.append(command("resume", "kill-switch/resume", input));
        return row;
      }));
      return stops.length;
    });
  }
  if (flags.circuit_breakers) {
    const box = section("breakers");
    dialog.append(node("small", label("resetHint")));
    poll("breakers", ({ rules, alerts }) => {
      const unique = new Map(alerts.map(alert => [alert.id, alert]));
      box.replaceChildren(...rules.map(rule => {
        const row = node("p", join(rule.bot_id, rule.service, label(rule.signal),
          label("window", { count: number(rule.threshold), seconds: number(rule.window_seconds) }),
          label(rule.open ? "open" : "closed")));
        if (rule.open) row.append(command("reset", "breakers/" + id(rule.id) + "/reset"));
        return row;
      }), ...Array.from(unique.values(), a => node("p", join(date(a.at), a.bot_id, a.service, label(a.signal)))));
      return rules.filter(rule => rule.open).length;
    });
  }
  if (flags.approvals) {
    const box = section("approvals");
    let previous;
    poll("approvals?status=pending", ({ approvals }) => {
      const ids = JSON.stringify(approvals.map(item => item.id));
      if (ids === previous) return approvals.length;
      previous = ids;
      box.replaceChildren(...approvals.map(item => {
        const path = "approvals/" + id(item.id);
        return node("details", node("summary", join(item.action, label(item.risk_tier), item.bot_id, date(item.created_at))),
          preview(item.preview), command("approve", path + "/approve"), command("deny", path + "/deny"));
      }));
      if (!approvals.length) box.textContent = label("none");
      return approvals.length;
    });
  }
  if (flags.hard_caps) {
    const box = section("caps");
    const bot = field("botId");
    let selected;
    form(box, "usage", [bot], async () => { selected = bot.value.trim(); await refresh(); });
    const usage = node("div"), policies = node("div");
    box.append(usage, policies);
    poll(() => "usage" + (selected ? "?bot_id=" + id(selected) : ""), result => {
      usage.replaceChildren(...(result.frozen ? [node("b", label("frozen"))] : []),
        ...limits(result.alerts), ...limits(result.headroom));
      return result.alerts.length + Number(result.frozen);
    });
    polls.push(async () => {
      if (!dialog.open) return 0;
      const result = await api("caps");
      policies.replaceChildren(...result.policies.flatMap(policy => ["daily", "monthly"].flatMap(period =>
        Object.entries(policy[period]).map(([metric, limit]) =>
          node("p", join(label(policy.scope), policy.bot_id, label(period), label(metric), number(limit)))))));
      return 0;
    });
  }
  if (flags.dry_run) {
    const box = section("dry_run");
    const action = field("action", true), bot = field("botId"), payload = field("payload");
    const result = node("div");
    form(box, "preview", [action, bot, payload], async () => {
      result.replaceChildren();
      const input = { action: action.value.trim() };
      if (bot.value.trim()) input.bot_id = bot.value.trim();
      if (payload.value.trim()) {
        try { input.payload = JSON.parse(payload.value); }
        catch { throw { code: "invalid_request" }; }
      }
      const data = await api("dry-run", input);
      result.append(node("p", join(label(data.risk_tier), message(data.code || data.decision))),
        preview(data.preview), ...limits(data.headroom), node("p", data.side_effects.join(" · ")));
    });
    box.append(result);
  }
  if (flags.audit) {
    const box = section("audit");
    const search = field("query"), bot = field("botId");
    const list = node("div");
    function query() {
      const params = new URLSearchParams();
      if (search.value.trim()) params.set("q", search.value.trim());
      if (bot.value.trim()) params.set("bot", bot.value.trim());
      return params;
    }
    form(box, "search", [search, bot], async () => {
      const { entries } = await api("audit?" + query());
      list.replaceChildren(...entries.map(item => {
        const decision = ["deny", "allow", "approval_required"].includes(item.decision)
          ? label(item.decision) : item.decision;
        const row = node("details", node("summary", join(date(item.at), item.actor, item.bot_id, item.action,
          label(item.risk_tier), decision)), preview(item.inputs), preview(item.outputs));
        if (flags.undo && item.risk_tier === "write_reversible" && item.undo && Object.keys(item.undo).length) {
          row.append(command("undo", "audit/" + id(item.id) + "/undo"));
        }
        return row;
      }));
      if (!entries.length) list.textContent = label("none");
    });
    box.querySelector("form").append(button("export", event => run(event.currentTarget, async () => {
      const params = query();
      params.set("format", "csv");
      const file = await api("audit/export?" + params);
      const link = node("a");
      link.href = URL.createObjectURL(file);
      link.download = "audit.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    })));
    box.append(list);
  }
  refresh = async () => {
    const current = ++generation;
    const results = await Promise.allSettled(polls.map(poll => poll()));
    if (generation !== current) return;
    const error = results.find(r => r.status === "rejected")?.reason;
    if (error) status.textContent = message(error.code);
    const count = results.reduce((total, r) => total + (r.value || 0), 0);
    entry.textContent = join(label("title"), count ? number(count) : error && "!");
  };
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
}
