// Chooses the Worker's database and writes worker/wrangler.local.jsonc.
// Usage: node worker/setup.mjs [--database hyperdrive|d1] [--id <configuration or database ID>]
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { databaseSetup } from "../ai/database.mjs";
import { t } from "../website/public/vibe/i18n.mjs";
import { resolveLanguage } from "../website/public/vibe/languages.mjs";

const { values } = parseArgs({ options: { database: { type: "string" }, id: { type: "string" } } });
const lang = resolveLanguage({ preferred_language: (process.env.LC_ALL || process.env.LANG)?.replace(/[_.].*/, "") });
const bindings = {
  hyperdrive: id => ({ hyperdrive: [{ binding: "HYPERDRIVE", id }] }),
  d1: id => ({ d1_databases: [{ binding: "DB", database_name: "blasto-vibe", database_id: id }] }),
};
const providers = Object.keys(bindings);

let terminal;
const ask = question => (terminal ??= createInterface({ input: process.stdin, output: process.stdout })).question(question);
let { database, id } = values;
if (!database) {
  for (const [index, provider] of providers.entries()) {
    const label = t("database." + provider, lang);
    const mark = provider === databaseSetup.recommended ? " (" + t("database.recommended", lang) + ")" : "";
    console.log(`${index + 1}. ${label}${mark}\n   ${t("database." + provider + ".detail", lang)}`);
  }
  const answer = (await ask(t("database.ask", lang) + " ")).trim();
  database = answer ? providers[answer - 1] : databaseSetup.recommended;
}
if (database && Object.hasOwn(bindings, database)) {
  id ??= (await ask(t("database." + database + ".id", lang) + " ")).trim();
}
terminal?.close();

if (!Object.hasOwn(bindings, database ?? "") || !/^[\w-]+$/.test(id)) {
  console.error(t("database.invalid", lang));
  process.exitCode = 1;
} else {
  const base = JSON.parse(readFileSync(new URL("wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const config = { ...base, vars: { ...base.vars, VIBE_DATABASE: database }, ...bindings[database](id) };
  writeFileSync(new URL("wrangler.local.jsonc", import.meta.url), JSON.stringify(config, null, 2) + "\n");
  console.log(t("database.saved", lang, { file: "worker/wrangler.local.jsonc" }));
  console.log("node worker/build.mjs && npx wrangler deploy --config worker/wrangler.local.jsonc");
}
