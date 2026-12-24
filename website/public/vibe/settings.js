import { action } from "./ui.mjs";
import { browserLanguage } from "./languages.mjs";
import { formatDate, formatDateTime } from "./datetime.mjs";
import { t, translatedValue, showSuspension } from "./i18n.mjs";

const locale = browserLanguage();
const label = (key, values) => t("license." + key, locale, values);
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
  badge.classList.toggle("active", data.valid && data.mode !== "grace");
  badge.textContent = data.valid ? label(data.mode === "grace" ? "grace" : data.is_trial ? "trial" : "active")
    : translatedValue("license." + data.status, locale, label("inactive"));
  const info = [];
  if (data.valid) {
    info.push(data.mode === "self_hosted" ? label("selfHosted") : data.plan);
    if (data.is_comped) info.push(label("complimentary"));
    const days = data.trial_days_remaining;
    if (data.is_trial && days != null) info.push(label(days === 1 ? "day" : "days", { count: days }));
    if (data.expires_at) info.push(t("expires", locale, { when: formatDate(data.expires_at, locale) }));
    if (data.grace_until) info.push(t("graceEnds", locale, { when: formatDateTime(data.grace_until, locale) }));
  } else {
    info.push(label(data.status === "unavailable" ? "retry" : "prompt"));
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
  form.addEventListener("submit", event => {
    event.preventDefault();
    const input = form.querySelector("input");
    const activate = input.id === "key";
    const button = event.submitter || form.querySelector("button");
    if (!input.value.trim()) return;
    action(button, async () => {
      const value = input.value.trim();
      enableForms(false);
      message.textContent = "";
      try {
        const response = await fetch("/api/license/" + (activate ? "activate" : "redeem"), {
          method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
          body: JSON.stringify(activate ? { license_key: value } : { code: value }),
          signal: AbortSignal.timeout(20000),
        });
        const data = await response.json();
        if (response.status === 402 && data.code === "LICENSE_SUSPENDED") {
          display(data);
          throw Error(t("license.unpaid", locale));
        }
        if (!response.ok || !data.valid) {
          const errors = { environment_key: "managed", admin_required: "admin",
            invalid: activate ? "checkKey" : "checkCode", expired: "expiredError" };
          throw Error(label(errors[data.status] || "failure"));
        }
        display(data);
        form.reset();
        message.textContent = label(activate ? "activated" : "redeemed");
      } catch (error) {
        throw error instanceof TypeError || error.name === "TimeoutError" ? Error(label("network")) : error;
      } finally {
        enableForms(true);
      }
    }, { toast: label(activate ? "activated" : "redeemed") });
  });
}
if (location.protocol !== "file:") loadStatus();
