// Notices a password or key in a message before it leaves this page. What it finds stays in the browser until the person decides.
const services = [
  ["Stripe", /\b(?:sk|rk)_(?:live|test)_\w{8,}|\bwhsec_[\w+/=]{8,}/],
  ["Anthropic", /\bsk-ant-[\w-]{8,}/],
  ["OpenRouter", /\bsk-or-[\w-]{8,}/],
  ["OpenAI", /\bsk-[\w-]{16,}/],
  ["GitHub", /\bgh[pousr]_\w{16,}|\bgithub_pat_\w{16,}/],
  ["GitLab", /\bglpat-[\w-]{16,}/],
  ["Slack", /\bxox[abeprs]-[\w-]{8,}/],
  ["Google", /\bAIza[\w-]{20,}/],
  ["AWS", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["SendGrid", /\bSG\.[\w-]{12,}\.[\w-]{12,}/],
  ["npm", /\bnpm_\w{20,}/],
  ["", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/],
  ["", /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/],
  ["", /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]+:[^\s/@]{3,}@[^\s"'`]+/i],
];
// Words that announce a value, in both languages. The value has to look like one, so "the password is required" is no find.
const named = /(?:pass(?:word|wd|code|phrase)|contraseña|clave|api[ _-]?key|secret(?:[ _-]?key)?|access[ _-]?key|token)["'`]?\s*(?::|=|\bis\b|\bes\b)\s*(?:"([^\s"]{6,})"|'([^\s']{6,})'|`([^\s`]{6,})`|([^\s"'`]{6,}))/gi;
const looksTyped = value => /\d/.test(value) && /[a-z]/i.test(value) || /[!@#$%^&*?+~]/.test(value) && /\w{3}/.test(value);
// Names, placeholders and code that only point to a value.
const pointer = /^(?:process\.|import\.|env\.|os\.|\$|<|\{|\[|\*{3}|https?:\/\/)|[()]|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** The first password or key in a text: its value and the service it belongs to, if its form tells. kept holds values that may stay. */
export function findSecret(text, kept = new Set()) {
  const finds = [];
  for (const [service, form] of services) {
    for (const match of text.matchAll(new RegExp(form.source, form.flags + "g"))) finds.push({ value: match[0], service, at: match.index });
  }
  for (const match of text.matchAll(named)) {
    // Quotes say where a value ends. Without them, the end of the sentence is not part of it.
    const quoted = match[1] ?? match[2] ?? match[3], value = quoted ?? match[4].replace(/[.,;:)\]}]+$/, "");
    if (value.length >= 6 && looksTyped(value) && !pointer.test(value)) finds.push({ value, service: "", at: match.index + match[0].lastIndexOf(value) });
  }
  return finds.filter(find => !kept.has(find.value)).sort((a, b) => a.at - b.at || b.value.length - a.value.length)[0];
}

/** Asks about every find in a text. Answers the text to send, or nothing when the person goes back to it. */
export function secretGuard({ dialog, api, submit, copy }) {
  const s = (key, values) => copy("keys." + key, values);
  const kept = new Set();
  const label = dialog.querySelector("[name=label]");
  let decide, find;
  const settle = answer => {
    const done = decide;
    decide = undefined;
    dialog.close();
    done?.(answer);
  };
  submit(dialog.querySelector("form"), async () => {
    const mine = decide;
    const { name } = await api("keys", { label: label.value.trim(), value: find.value });
    // The person may have gone back meanwhile, and the window may ask about something else now.
    if (mine && mine === decide) settle({ name });
  });
  dialog.querySelector("[data-keep]").onclick = () => settle({ keep: true });
  // The event of one window can arrive after the next find opened it again.
  dialog.addEventListener("close", () => { if (!dialog.open) settle(); });
  return async text => {
    while ((find = findSecret(text, kept))) {
      const { value, service } = find;
      label.value = service && s("found_label", { service });
      dialog.querySelector("[data-found]").textContent = value.slice(0, 4) + "…";
      dialog.querySelector("[role=alert]").textContent = "";
      const answer = await new Promise(resolve => {
        decide = resolve;
        dialog.showModal();
        label.focus();
      });
      if (!answer) return;
      if (answer.keep) kept.add(value);
      else text = text.replaceAll(value, s("found_stored", { name: answer.name }));
    }
    return text;
  };
}
