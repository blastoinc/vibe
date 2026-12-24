const KEYS = {
  "Invalid login": "signup.invalid",
  invalid_credentials: "signup.invalid",
  INVALID_CREDENTIALS: "signup.invalid",
  unauthorized: "signup.invalid",
  "Try again in 15 minutes": "signup.RATE_LIMITED",
  RATE_LIMITED: "signup.RATE_LIMITED",
  rate_limited: "signup.RATE_LIMITED",
  "Use at least 12 characters": "signup.passwordShort",
  "Invalid input": "signup.Invalid input",
  "Server error": "signup.server",
  DATABASE_UNAVAILABLE: "database.unavailable",
  LICENSE_SUSPENDED: "license.unpaid",
  TURNSTILE_REQUIRED: "signup.TURNSTILE_REQUIRED",
  TURNSTILE_FAILED: "signup.TURNSTILE_FAILED",
  TURNSTILE_UNAVAILABLE: "signup.TURNSTILE_UNAVAILABLE",
  mfa_required: "signup.mfa",
  MFA_REQUIRED: "signup.mfa",
  mfa_failed: "signup.mfa",
  MFA_FAILED: "signup.mfa",
  invalid_mfa: "signup.mfa",
  invalid_otp: "signup.mfa",
  invalid_totp: "signup.mfa",
  totp_failed: "signup.mfa",
  challenge_failed: "signup.mfa",
  webauthn_failed: "signup.mfa",
  passkey_failed: "signup.mfa",
  oauth_failed: "signup.sso",
  OAUTH_FAILED: "signup.sso",
  sso_failed: "signup.sso",
  SSO_FAILED: "signup.sso",
  oauth_denied: "signup.sso",
  access_denied: "signup.sso",
  ACCESS_DENIED: "sso.ACCESS_DENIED",
  SIGN_IN_FAILED: "sso.SIGN_IN_FAILED",
  ACCOUNT_CONFLICT: "sso.ACCOUNT_CONFLICT",
  CORE_UNAVAILABLE: "sso.CORE_UNAVAILABLE",
  MANAGED_BY_CORE: "sso.MANAGED_BY_CORE",
  SIGN_IN_REQUIRED: "sso.SIGN_IN_REQUIRED",
  INVALID_LOGIN: "sso.INVALID_LOGIN",
  READ_ONLY: "sso.READ_ONLY",
  INVITE_REQUIRED: "signup.INVITE_REQUIRED",
  INVITE_INVALID: "signup.INVITE_INVALID",
  INVITE_REVOKED: "signup.INVITE_REVOKED",
  INVITE_EXPIRED: "signup.INVITE_EXPIRED",
  INVITE_EXHAUSTED: "signup.INVITE_EXHAUSTED",
  INVITE_SERVICE_UNAVAILABLE: "signup.INVITE_SERVICE_UNAVAILABLE",
  ADMIN_UNAVAILABLE: "signup.ADMIN_UNAVAILABLE",
};

function firstText(...values) {
  return values.find(value => typeof value === "string" && value.trim());
}

function mapped(copy, value) {
  if (!value) return "";
  if (KEYS[value]) return copy(KEYS[value]);
  if (value.startsWith("TURNSTILE_")) {
    try { return copy("signup." + value); } catch { return ""; }
  }
  if (/mfa|totp|otp|2fa|webauthn|passkey|challenge/i.test(value)) return copy("signup.mfa");
  if (/oauth|sso|saml|oidc/i.test(value)) return copy("signup.sso");
  return "";
}

export function authFailureMessage(input, copy) {
  if (input?.network) return copy("signup.network");
  const status = Number(input?.status) || 0;
  const known = mapped(copy, input?.code) || mapped(copy, input?.error) || mapped(copy, input?.message);
  if (known) return known;
  const expiredLink = input?.action === "reset-password" || input?.action === "verify-email/confirm" ||
    input?.path === "auth/reset-password" || input?.path === "auth/verify-email/confirm";
  if (firstText(input?.error, input?.message) === "Invalid or expired request") {
    return copy(expiredLink ? "signup.expired" : "signup.failed");
  }
  if (status === 429) return copy("signup.RATE_LIMITED");
  if (status >= 500) return copy("signup.server");
  if (input?.action === "login" || input?.path === "auth/login") {
    if (status === 401 || status === 403) return copy("signup.invalid");
    return copy("signup.failed");
  }
  if (expiredLink) return copy("signup.expired");
  return copy("signup.failed");
}

export function clearAuthAlert(banner) {
  if (!banner) return;
  const text = banner.querySelector("[data-auth-alert-text]");
  if (text) text.textContent = "";
  banner.hidden = true;
}

export function showAuthAlert(banner, message) {
  if (!banner) return;
  const text = banner.querySelector("[data-auth-alert-text]") || banner;
  text.textContent = message;
  banner.hidden = false;
  banner.setAttribute("role", "alert");
  banner.setAttribute("aria-live", "assertive");
  banner.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  banner.focus?.();
}
