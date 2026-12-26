import { action } from "./ui.mjs";
import { t } from "./i18n.mjs";
import { browserLanguage, localeFor } from "./languages.mjs";
import { formatDateTime } from "./datetime.mjs";
import { defaultCoreHome } from "./core-home.mjs";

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
  if (!["kill_switch", "approvals"].some(k => flags[k])) return;
  document.querySelector("#guide")?.append(node("p", label("setup")));
  let home = defaultCoreHome();
  try {
    const data = await fetch("/api/app-switcher", { cache: "no-store" }).then(response => response.json());
    const url = data.switcher?.entitled_apps?.find(app => app.id === "core")?.web_url;
    if (typeof url === "string" && /^https?:\/\//.test(url)) home = url.replace(/\/$/, "");
  } catch { /* Keep the Core address for this host. */ }
  const entry = node("a", label("title"));
  entry.href = home + "/";
  entry.id = "trust-entry";
  (document.querySelector(".blasto-topbar-nav .app-actions") || document.querySelector(".app-actions") || document.querySelector(".blasto-topbar-nav") || document.querySelector("header")).append(entry);
  refresh = async () => {};
}
