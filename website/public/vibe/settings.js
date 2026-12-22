import { browserLanguage } from "./languages.mjs";
import { formatDate, formatDateTime } from "./datetime.mjs";
import { t, showSuspension } from "./i18n.mjs";

const locale = browserLanguage();
const badge = document.querySelector("#status");
const detail = document.querySelector("#detail");
const message = document.querySelector("#message");

function enableForms(enabled) {
  for (const fields of document.querySelectorAll("fieldset")) fields.disabled = !enabled;
}

function display(data) {
  if (showSuspension(detail, data, locale)) {
    badge.classList.remove("active");
    badge.textContent = "";
    return;
  }
  const labels = { missing_key: "No license key", unavailable: "Verification unavailable",
    invalid: "Invalid license", expired: "Expired", revoked: "Revoked", suspended: "Suspended" };
  badge.classList.toggle("active", data.valid && data.mode !== "grace");
  badge.textContent = data.valid ? (data.mode === "grace" ? "Offline grace" : data.is_trial ? "Trial" : "Active")
    : labels[data.status] || "Inactive";
  const info = [];
  if (data.valid) {
    info.push(data.mode === "self_hosted" ? "Self-hosted" : data.plan);
    if (data.is_comped) info.push("Complimentary");
    const days = data.trial_days_remaining;
    if (data.is_trial && days != null) info.push(days + (days === 1 ? " day left" : " days left"));
    if (data.expires_at) info.push(t("expires", locale, { when: formatDate(data.expires_at, locale) }));
    if (data.grace_until) info.push(t("graceEnds", locale, { when: formatDateTime(data.grace_until, locale) }));
  } else {
    info.push(data.status === "unavailable" ? "Try again when Admin is reachable." : "Activate a key or redeem a code below.");
  }
  detail.textContent = info.join(" · ");
}

async function loadStatus() {
  try {
    const response = await fetch("/api/license/status", { cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok && response.status !== 402) return;
    const data = await response.json();
    if (data.api_version !== "1" || typeof data.valid !== "boolean") return;
    display(data);
    enableForms(true);
  } catch { /* Keep the static, disabled view. */ }
}

for (const form of document.forms) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const input = form.querySelector("input");
    const activate = input.id === "key";
    const value = input.value.trim();
    if (!value) return;
    enableForms(false);
    message.textContent = "Checking…";
    try {
      const response = await fetch("/api/license/" + (activate ? "activate" : "redeem"), {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
        body: JSON.stringify(activate ? { license_key: value } : { code: value }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await response.json();
      if (response.status === 402 && data.code === "LICENSE_SUSPENDED") {
        message.textContent = "";
        display(data);
      } else if (response.ok && data.valid) {
        display(data);
        form.reset();
        message.textContent = activate ? "License activated." : "Code redeemed.";
      } else {
        const errors = { environment_key: "This license is managed by the server.",
          admin_required: "Redemption requires a Blasto Admin connection.",
          invalid: activate ? "Check your license key." : "Check your redemption code.",
          expired: "This license has expired." };
        message.textContent = errors[data.status] || "Could not verify the license. Try again later.";
      }
    } catch {
      message.textContent = "Could not reach the Vibe server.";
    } finally {
      enableForms(true);
    }
  });
}
if (location.protocol !== "file:") loadStatus();
