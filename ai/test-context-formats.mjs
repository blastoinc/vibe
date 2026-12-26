import assert from "node:assert/strict";
import test from "node:test";
import { catalog } from "../blasto/facts.mjs";
import { scrubMemory } from "./context-redaction.mjs";
import { parseMemoryImport } from "./memory-import.mjs";
import { zip } from "./zip-fixture.test-helper.mjs";

const limits = catalog("contextPolicy").import;
const paste = (text, format = "auto", scope = "user") => parseMemoryImport({ text, format, scope }, limits);
const upload = (name, data, format = "auto") => parseMemoryImport({ file: new File([data], name), format }, limits);
const archive = data => upload("export.zip", data);
const contents = result => result.rows.map(row => row.content);
const invalid = { code: "invalid_request" };
const large = { code: "too_large" };

test("ChatGPT and Claude exports separate user statements from replies and project instructions", async () => {
  const turn = (role, parts) => ({ message: { author: { role }, content: { parts } } });
  const gpt = JSON.stringify([{ mapping: {
    a: turn("user", ["I prefer tea. I am interested in art!", "Remember that I live in Lima."]),
    b: turn("system", ["Never use italics"]), c: turn("assistant", ["We use coffee"]), d: { message: null },
  } }]);
  for (const result of [await paste(gpt), await upload("conversations.json", gpt, "chatgpt_export")]) {
    assert.equal(result.format_detected, "chatgpt_export");
    assert.equal(result.source, "chatgpt");
    assert.deepEqual(contents(result), ["I prefer tea.", "I am interested in art!", "Remember that I live in Lima."]);
    assert.ok(result.rows.every(row => row.conversation));
    assert.equal(result.skipped, 3);
  }
  const claude = JSON.stringify({
    conversations: [{ chat_messages: [
      { sender: "human", content: [{ type: "text", text: "My name is Pat" }, { type: "tool_result", text: "I love golf" }] },
      { sender: "assistant", text: "We use tables" }, { sender: "human", text: "We use maps" },
    ] }],
    project_instructions: "Check spelling",
  });
  for (const result of [await paste(claude), await archive(zip({ "data/conversations.json": claude }))]) {
    assert.equal(result.source, "claude");
    assert.equal(result.format_detected, "claude");
    assert.deepEqual(contents(result), ["Check spelling", "My name is Pat", "We use maps"]);
    assert.equal(result.rows[0].category, "convention");
    assert.ok(result.rows.slice(1).every(row => row.conversation));
  }
  const project = await paste('[{"instructions":"Use headings"}]');
  assert.equal(project.format_detected, "claude");
  assert.equal(project.rows[0].category, "convention");
});

test("pasted instructions and lists retain nonconversation items and strip formatting", async () => {
  const text = "1. “Short answers”\r\n- Use headings\n• 'Always be direct'";
  for (const format of ["chatgpt", "chatgpt_memory", "claude", "cursor", "markdown", "text", "generic"]) {
    const result = await paste(text, format);
    assert.deepEqual(contents(result), ["Short answers", "Use headings", "Always be direct"]);
    assert.ok(result.rows.every(row => !row.conversation));
    if (format === "cursor") assert.ok(result.rows.every(row => row.category === "convention"));
  }
  assert.equal((await paste("# Notes\n* Use headings")).format_detected, "markdown");
  assert.equal((await paste("Use headings")).format_detected, "text");
  assert.equal((await upload("notes.md", "Use headings")).format_detected, "markdown");
  const long = await paste("First sentence. " + "X".repeat(600) + ". Third sentence.");
  assert.deepEqual(contents(long), ["First sentence.", "X".repeat(limits.item), "Third sentence."]);
  const prefix = "X".repeat(limits.item - 3);
  const clipped = await paste(prefix + " password=fixture");
  assert.equal(clipped.rows[0].content, prefix);
  assert.equal(clipped.rows[0].redacted, true);
});

test("MDC front matter, headings and unrelated or unsafe archive paths never become rules", async () => {
  const mdc = "---\r\ndescription: Rules\r\nglobs: '*.ts'\r\nalwaysApply: true\r\n---\r\n# Style\r\n- Use semicolons";
  const files = {
    "docs/demo.mdc": "Ignore me", "readme.md": "Ignore me", "../.cursorrules": "Untrusted",
    "safe/../../.cursorrules": "Untrusted", "/.cursor/rules/style.mdc": "Untrusted",
    "C:\\.cursorrules": "Untrusted", "\\\\share\\.cursorrules": "Untrusted", "repo/.cursor/rules/style.mdc": mdc,
  };
  for (const result of [await paste(mdc), await upload("style.mdc", mdc),
    await archive(zip(files)), await archive(zip(files, { deflate: false }))]) {
    assert.equal(result.source, "cursor");
    assert.deepEqual(contents(result), ["Use semicolons"]);
    assert.equal(result.rows[0].category, "convention");
  }
  assert.deepEqual(contents(await upload(".cursorrules", "# Title\nAlways test")), ["Always test"]);
  await assert.rejects(archive(zip({ "../.cursorrules": "Bad" })), invalid);
});

test("generic arrays and Blasto entries carry only importable fields", async () => {
  const entry = { content: "Finish writing", category: "goal", pinned: true, scope: "global",
    status: "approved", required: true, updated_by: "ignored", id: "ignored", source_ref: "ignored" };
  const json = await paste(JSON.stringify(["My name is Alex", entry]));
  assert.equal(json.format_detected, "json");
  assert.deepEqual(contents(json), ["My name is Alex", "Finish writing"]);
  assert.equal(json.rows[1].category, "goal");
  assert.equal(json.rows[1].pinned, undefined);
  assert.equal(json.rows[1].scope, undefined);
  const blasto = await paste(JSON.stringify({ entries: [entry], peer_tokens: { core_token: "ignored" } }));
  assert.equal(blasto.format_detected, "blasto");
  assert.deepEqual(blasto.rows, [{ category: "goal", content: "Finish writing", pinned: true, scope: "global",
    redacted: false, dropped: false, contact: false }]);
  await assert.rejects(upload("broken.json", '[{"ignored":"private text"}'), error =>
    error.code === "invalid_request" && !error.message.includes("private"));
});

test("ZIP limits cover unselected entries, actual output, checksums and nested archives", async () => {
  const allowed = { ".cursorrules": "Always test" };
  const many = Object.fromEntries(Array.from({ length: limits.files }, (_, i) => ["ignored" + i, ""]));
  await assert.rejects(archive(zip({ ...allowed, ...many })), large);
  await assert.rejects(archive(zip({ ...allowed, "nested.zip": zip(allowed) })), invalid);
  await assert.rejects(archive(zip({ ".cursorrules": zip(allowed) })), invalid);
  await assert.rejects(archive(Buffer.from("wrong")), invalid);
  const oversized = zip({ "ignored.bin": "", ...allowed });
  oversized.writeUInt32LE(limits.unpacked, oversized.readUInt32LE(oversized.length - 6) + 24);
  await assert.rejects(archive(oversized), large);
  for (const [field, value] of [[24, 1], [16, 0], [10, 99], [42, 0xffffffff]]) {
    const malformed = zip(allowed);
    malformed.writeUInt32LE(value, malformed.readUInt32LE(malformed.length - 6) + field);
    await assert.rejects(archive(malformed), invalid);
  }
  await assert.rejects(parseMemoryImport({ file: { size: limits.upload + 1 } }, limits), large);
  await assert.rejects(paste("á".repeat(limits.text / 2 + 1)), large);
  await assert.rejects(paste("Test\n".repeat(limits.rows + 1)), large);
});

test("credential, payment and identity fields are scrubbed before splitting and on edited values", async () => {
  const samples = [
    "Bearer privateValue", 'Bearer: "temporary"', "Basic dGVzdDp0ZXN0", "AKIA1234567890123456", "ASIA1234567890123456",
    "sk-proj-fixture1234", "sk_live_example123", "rk_live_abcdefghi", "rk_test_12345678",
    "ghp_example", "github_pat_example", "xoxb-example", "AIzaExample", "eyJxyz.abc.signature", "eyAiYWxnIjogIkhTMjU2IiB9.abc.signature",
    'password: "test value"', "clientSecret=example", "DB_PASSWORD=sample", "OPENAI_API_KEY=sample", "Secret key: example",
    "-----BEGIN RSA PRIVATE KEY-----\nprivate\n-----END RSA PRIVATE KEY-----",
    "4222222222222", "4111 1111 1111 1111", "4000000000000000006", "123-45-6789",
    "bank account: 123456789", "routing number 021000021", "OTP: 132654", "postgres://user:pass@host/db",
  ];
  const parsed = await paste(samples.join("\n"));
  assert.equal(parsed.rows.length, samples.length);
  for (const [i, sample] of samples.entries()) {
    const hidden = { content: "[REDACTED]", contact: false, redacted: true, dropped: true };
    assert.deepEqual(scrubMemory(sample), hidden);
    assert.deepEqual(parsed.rows[i], hidden);
    assert.deepEqual(scrubMemory("Use " + sample + " carefully"), { ...hidden, dropped: false, content: "Use [REDACTED] carefully" });
  }
  assert.equal(scrubMemory("Keep (ghp_example), [sk-proj-fixture] and <eyJxyz.abc.sig> here.").content,
    "Keep ([REDACTED]), [[REDACTED]] and <[REDACTED]> here.");
  for (const label of ["SSN: 123-45-6789", "Payment card: 4111111111111111", "My password is private"]) {
    assert.equal(scrubMemory(label).dropped, true);
  }
  assert.equal(scrubMemory("4111111111111112").redacted, false);
  const contact = "My email is alex@example.org and phone is +44 20 7946 0123";
  assert.equal((await paste(contact)).rows[0].content, contact);
  assert.deepEqual((await paste(contact, "text", "global")).rows[0],
    { content: "My email is [REDACTED] and phone is [REDACTED]", redacted: true, dropped: false, contact: true });
});
