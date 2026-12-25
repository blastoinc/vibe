import { action } from "/vibe/ui.mjs";
import { guardedFetch, mountTrust } from "/vibe/trust.mjs";
mountTrust();
import { localizePage, translatedValue } from "./i18n.mjs";
import { mountRepoPickers } from "./repo-picker.mjs";
const { copy, lang } = localizePage();

function stateLabel(value) {
  return translatedValue("vcs." + String(value).toLowerCase(), lang, value);
}
mountRepoPickers();
const $ = selector => document.querySelector(selector);
const repo = $("#repo");
let selected;

async function api(path, data) {
  const response = await guardedFetch("/api/vcs/" + path + (data ? "" : "?repo=" + encodeURIComponent(repo.value)),
    data && { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, repo: repo.value }) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

// Keep the active repository and selected PR fixed while a request is in flight.
function task(fn) {
  return async event => {
    event?.preventDefault();
    const button = event?.submitter || event?.currentTarget;
    async function perform() {
      $("#notice").textContent = copy("vcs.working");
      const controls = document.querySelectorAll("section button,section select,section input");
      controls.forEach(el => el.disabled = true);
      try {
        const message = await fn();
        $("#notice").textContent = message || "";
        if (message) BlastoUI.toast(message, { kind: message === copy("vcs.unconfirmed") ? "warning" : "success" });
      } catch {
        $("#notice").textContent = copy("vcs.failure");
        throw Error(copy("vcs.failure"));
      } finally {
        controls.forEach(el => el.disabled = false);
      }
    }
    if (button?.matches("button")) return action(button, perform, { errorBox: document.createElement("div") });
    await perform().catch(() => {});
  };
}

function form(id, fn, question) {
  $(id).onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    if (question && !confirm(question(data))) return;
    return task(() => fn(data))(event);
  };
}

async function list(target, path, render) {
  const list = $(target);
  list.replaceChildren();
  try {
    const rows = await api(path);
    if (!rows.length) list.textContent = copy("vcs.empty");
    for (const row of rows) {
      const item = document.createElement("li");
      const [label, action, handler, question] = render(row);
      if (URL.parse(row.url)?.protocol === "https:") {
        const link = document.createElement("a");
        Object.assign(link, { href: row.url, textContent: label, target: "_blank", rel: "noopener noreferrer" });
        item.append(link);
      } else item.append(label);
      if (action) {
        const button = document.createElement("button");
        button.textContent = action;
        button.onclick = event => {
          if (!question || confirm(question)) return task(handler)(event);
        };
        item.append(" ", button);
      }
      list.append(item);
    }
  } catch (error) {
    list.textContent = copy("vcs.failure");
  }
}

const pulls = () => list("#prList", "pulls", pr =>
  ["#" + pr.id + " " + pr.title + " · " + stateLabel(pr.state), copy("vcs.inspectAction"), () => inspect(pr.id)]);
const links = () => list("#linkList", "cross-links", link => [link.product + " / " + link.workspace]);
const runs = () => list("#runList", "actions", run => [
  (run.name || run.id) + " · " + stateLabel(run.status), copy("vcs.cancel"), async () => {
    await api("actions/" + encodeURIComponent(run.id) + "/cancel", {});
    await runs();
    return copy("vcs.cancelledRequest");
  }, copy("vcs.confirmCancel", { id: run.id }),
]);

async function refresh() {
  $("article").hidden = true;
  $("main").hidden = !repo.value;
  $("#inspect").reset();
  $("#gateway").hidden = !repo.value.startsWith("origin:");
  $("#trigger input").required = !repo.value.startsWith("bitbucket:");
  if (repo.value) await Promise.all([pulls(), runs(), links()]);
}

async function inspect(number) {
  $("article").hidden = true;
  selected = await api("pulls/" + number + "/merge-status");
  $("#inspect input").value = selected.id;
  const status = selected.mergeable === null ? copy("vcs.unknown") : selected.mergeable ? copy("vcs.mergeable") : copy("vcs.blocked");
  $("#status").textContent = "#" + selected.id + " " + selected.title + " · " + selected.head + " → " + selected.base + " · " + status;
  $("#merge button").hidden = selected.mergeable === false;
  $("article").hidden = false;
  await list("#reviews", "pulls/" + number + "/reviews", row =>
    [(row.author || copy("vcs.reviewer")) + " · " + stateLabel(row.event) + " " + row.body]);
}

repo.onchange = task(refresh);
$("#pulls").onclick = task(pulls);
$("#runs").onclick = task(runs);
form("#connect", async data => {
  const { id } = await api("repos", data);
  if (![...repo.options].some(option => option.value === id)) repo.add(new Option(id));
  repo.value = id;
  await refresh();
});
form("#create", async data => {
  const pr = await api("pulls", data);
  await pulls();
  return copy("vcs.created", { id: pr.id });
});
form("#inspect", data => inspect(data.number));
form("#review", async data => {
  await api("pulls/" + selected.id + "/reviews", data);
  $("#review").reset();
  await inspect(selected.id);
});
form("#merge", async data => {
  const result = await api("pulls/" + selected.id + "/merge", { ...data, sha: selected.sha, base: selected.base });
  await refresh();
  return result.merged ? copy("vcs.merged") : copy("vcs.unconfirmed");
}, data => copy("vcs.confirmMerge", { strategy: stateLabel(data.strategy), repo: repo.value, id: selected.id, base: selected.base }));
form("#trigger", async data => {
  await api("actions", data);
  await runs();
  return copy("vcs.requested");
});
form("#bind", async data => {
  await api("cross-links", data);
  await links();
});
task(async () => {
  for (const { id } of await api("repos")) repo.add(new Option(id));
  await refresh();
})();
