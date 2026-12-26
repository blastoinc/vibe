// Credential patterns from Blasto Core's blasto_node/redaction.py. Scrub whole
// blocks before key/value pairs so "private_key: -----BEGIN ..." cannot leak a tail.
const mask = "[REDACTED]";
const privateKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi;
const secret = new RegExp([
  /\b(?:Bearer|Basic)\s+[\w.+/=-]+|(?:AKIA|ASIA)[A-Z0-9]{16}/.source,
  /bt_[a-f0-9-]{64,}|(?<![a-z0-9])(?:sk[-_]|rk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[\w-]{6,}/.source,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/.source,
].join("|"), "gi");
const key = /(?:api(?:\s+|[_-])?key|access[ _-]?key(?:[ _-]?id)?|secret(?:[ _-]?access[ _-]?key)?|password|passwd|authorization|private[ _-]?key|credentials?|(?:access[ _-]?|refresh[ _-]?|lease[ _-]?|id[ _-]?)?token)/;
const pair = new RegExp(/(?:\b|_)/.source + key.source +
  /["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}]+)/.source, "gi");

const connection = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]*:[^\s/@]+@[^\s"']*/gi;
const ssn = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const account = /(?:\b|_)(?:(?:bank[\s_-]*)?(?:account|acct|routing)|bank|aba)(?:[\s_-]*(?:number|num|no))?\b\.?/;
const code = /(?:\b|_)(?:[mt]?otp|2fa|mfa|passcode|one[\s_-]*time|verification|authentication|security|login[\s_-]*(?:code|passcode|password))(?:[\s_-]*(?:code|passcode|password|pin))?\b/;
const label = /["']?(?:\s*(?:[:=#-]|is\b))?\s*["']?/;
const bankNumber = new RegExp(account.source + label.source + /\d(?:[ -]?\d){3,}/.source, "gi");
const oneTimeCode = new RegExp(code.source + label.source +
  /(?:\d(?:[ -]?\d){3,}\b|(?=[a-z-]{0,11}\d)[a-z0-9-]{4,12}\b)/.source, "gi");
// Require a complete number, not a Luhn-valid substring of an entry UUID.
const card = /(?<!\w)(?<![a-f\d]{4}-)\d(?:[ -]?\d){12,18}(?!\w|-[a-f\d]{4})/gi;
const email = /(?<![\p{L}\p{N}_.%+-])[\p{L}\p{N}_.%+-]+@[\p{L}\p{N}_.-]+\.\p{L}{2,}/gu;
const phone = /(?<!\w)(?<![a-f\d]{4}-)(?:\+\d(?:[ ().-]{0,3}\d){7,14}|(?:1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}|\d{3}[.-]\d{4})(?!\w)/gi;

function redactCard(value) {
  const digits = value.replace(/\D/g, "");
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if ((digits.length - i) % 2 === 0) digit *= 2;
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0 ? mask : value;
}

export function redactContext(text, company = false) {
  const clean = text.replace(privateKey, mask).replace(connection, mask).replace(secret, mask)
    .replace(bankNumber, mask).replace(oneTimeCode, mask).replace(ssn, mask)
    .replace(card, redactCard).replace(pair, mask);
  return company ? clean.replace(email, mask).replace(phone, mask) : clean;
}
