import { t } from "./i18n.mjs";

const DAY = 86400000;
const COOLDOWN = 14 * DAY;
const DISMISS_KEY = "vibe.upsell.trial";
const SESSION_KEY = "vibe.upsell.trial.session";

export function freeCapacity(license) {
  return license?.valid === true && (license.plan === "free" || license.fallback === true);
}

export function upgradeHref(license) {
  try {
    const url = new URL(license?.upgrade_url || "https://blasto.dev/");
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "https://blasto.dev/";
  } catch {
    return "https://blasto.dev/";
  }
}

export function projectCapCopy(license, locale) {
  return t(license?.pricing_announced ? "upsell.projectCapPriced" : "upsell.projectCap", locale);
}

export async function loadLicense() {
  try {
    const response = await fetch("/api/license/status", { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok && response.status !== 402) return null;
    const data = await response.json();
    return data?.api_version === "1" ? data : null;
  } catch {
    return null;
  }
}

function dismissed() {
  try {
    const until = Number(localStorage.getItem(DISMISS_KEY) || 0);
    if (until > Date.now()) return true;
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markShown() {
  try { sessionStorage.setItem(SESSION_KEY, "1"); } catch { /* Storage disabled */ }
}

function markDismissed() {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now() + COOLDOWN));
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch { /* Storage disabled */ }
}

export function mountTrialBanner(license, locale, root = document) {
  const box = root.querySelector("#trialNotice");
  if (!box) return;
  const days = license?.trial_days_remaining;
  const ending = license?.valid && license.is_trial && (days === 3 || days === 1 || days === 0);
  if (!ending || dismissed()) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const key = days === 0 ? "license.trialToday" : days === 1 ? "license.trialOne" : "license.trialSoon";
  const text = document.createElement("p");
  text.textContent = t(key, locale, { count: days });
  const plan = document.createElement("a");
  plan.href = upgradeHref(license);
  plan.textContent = t("license.choosePlan", locale);
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = t("license.dismiss", locale);
  dismiss.onclick = () => {
    markDismissed();
    box.hidden = true;
    box.replaceChildren();
  };
  box.replaceChildren(text, plan, dismiss);
  box.hidden = false;
  markShown();
}

export function fillCapNote(node, license, locale, kind) {
  if (!node) return;
  const show = freeCapacity(license) && (
    kind === "projects" ? (license.entitlements?.max_projects ?? 1) > 0
      : kind === "workers" ? (license.entitlements?.max_workers ?? 1) === 1
        : (license.entitlements?.max_users ?? 1) === 1);
  node.hidden = !show;
  if (!show) {
    node.replaceChildren();
    return;
  }
  const priced = license.pricing_announced === true;
  const key = kind === "workers" ? (priced ? "upsell.workersPriced" : "upsell.workers")
    : kind === "members" ? (priced ? "upsell.membersPriced" : "upsell.members")
      : (priced ? "upsell.projectCapPriced" : "upsell.projectCap");
  const text = document.createElement("span");
  text.textContent = t(key, locale);
  const link = document.createElement("a");
  link.href = upgradeHref(license);
  link.textContent = t(kind === "members" ? "upsell.viewTeam" : kind === "workers" ? "upsell.viewSolo" : "license.upgrade", locale);
  node.replaceChildren(text, " ", link);
}

export function fillProjectCap(box, license, locale, { active, currentId, onArchive }) {
  if (!box) return false;
  const capped = freeCapacity(license) && (license.entitlements?.max_projects ?? 1) > 0 &&
    active >= (license.entitlements?.max_projects ?? 1);
  box.hidden = !capped;
  box.replaceChildren();
  if (!capped) return false;
  const text = document.createElement("p");
  text.textContent = projectCapCopy(license, locale);
  const archive = document.createElement("button");
  archive.type = "button";
  archive.textContent = t("upsell.archive", locale);
  archive.disabled = !currentId;
  archive.onclick = () => onArchive?.(currentId);
  const upgrade = document.createElement("a");
  upgrade.href = upgradeHref(license);
  upgrade.textContent = t("upsell.upgradeSolo", locale);
  const actions = document.createElement("div");
  actions.className = "row";
  actions.append(archive, upgrade);
  box.append(text, actions);
  return true;
}
