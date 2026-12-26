// Decode untrusted uploads entirely in memory. Only scrubbed text and source
// facts reach the Blasto classifier. Never forward parser errors or raw JSON.
import { Buffer } from "node:buffer";
import { crc32, inflateRawSync } from "node:zlib";
import { redactContext, scrubMemory } from "./context-redaction.mjs";

const decoder = new TextDecoder("utf-8", { fatal: true });
const fail = (code = "invalid_request") => { throw Object.assign(new Error(code), { code }); };
const within = (value, limit) => { if (value > limit) fail("too_large"); };
const cursorFile = /\.(?:cursorrules|mdc)$/i;
const allowedMember = /(?:^|\/)(?:conversations\.json|\.cursorrules|\.cursor\/rules\/[^/]+\.mdc)$/i;

// Read the ZIP central directory, including sizes for entries we ignore.
// Never extract paths to disk. Bound deflate output independently of the
// declared sizes, and compare each selected member with its local header.
function* members(zip, limits) {
  let end = zip.length - 22;
  const start = Math.max(0, end - 65535);
  while (end >= start && (zip.readUInt32LE(end) !== 0x06054b50 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length)) end--;
  if (end < start || zip.readUInt32LE(end + 4)) fail();
  const count = zip.readUInt16LE(end + 10), directory = zip.readUInt32LE(end + 16);
  within(count, limits.files);
  if (count !== zip.readUInt16LE(end + 8) || directory + zip.readUInt32LE(end + 12) !== end) fail();

  let offset = directory, total = 0;
  const selected = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) fail();
    const size = zip.readUInt32LE(offset + 24);
    total += size;
    within(total, limits.unpacked);
    const next = offset + 46 + zip.readUInt16LE(offset + 28);
    const name = zip.toString("utf8", offset + 46, next).replaceAll("\\", "/");
    if (/\.(?:zip|tar|tgz|7z|rar|gz|xz|bz2)$/i.test(name)) fail();
    if (!name.includes("..") && !/^(?:\/|[a-z][\w+.-]*:)|\0/i.test(name) && allowedMember.test(name)) {
      selected.push({ name, size, offset });
    }
    offset = next + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  if (offset !== end || !selected.length) fail();

  for (const { name, size, offset } of selected) {
    const local = zip.readUInt32LE(offset + 42), method = zip.readUInt16LE(offset + 10);
    const flags = zip.readUInt16LE(local + 6) | zip.readUInt16LE(offset + 8);
    if (zip.readUInt32LE(local) !== 0x04034b50 || zip.readUInt16LE(local + 8) !== method ||
        (flags & 1) || ![0, 8].includes(method)) fail();
    const nameEnd = local + 30 + zip.readUInt16LE(local + 26);
    if (zip.toString("utf8", local + 30, nameEnd).replaceAll("\\", "/") !== name) fail();
    const from = nameEnd + zip.readUInt16LE(local + 28), to = from + zip.readUInt32LE(offset + 20);
    if (to > directory) fail();
    const packed = zip.subarray(from, to);
    const data = method ? inflateRawSync(packed, { maxOutputLength: Math.max(1, size) }) : packed;
    if (data.length !== size || crc32(data) !== zip.readUInt32LE(offset + 16) ||
        (size >= 4 && data.readUInt32LE(0) === 0x04034b50)) fail();
    yield { name, text: decoder.decode(data) };
  }
}

const list = items => Array.isArray(items) ? items : [];
function messageText(message) {
  const body = message.content;
  if (typeof body === "string") return body;
  if (typeof message.text === "string" && message.text) return message.text;
  if (typeof body?.text === "string") return body.text;
  return list(body?.parts ?? body).map(part => typeof part === "string" ? part :
    part?.type === "text" && typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n");
}

function readJson(data, format, name, add, skip) {
  const items = Array.isArray(data) ? data : data?.conversations ?? [data];
  if (!Array.isArray(items)) fail();
  const claude = format === "claude" || Array.isArray(data?.projects) || data?.project_instructions ||
    items.some(row => row?.chat_messages || row?.project_instructions || row?.instructions ||
      row?.prompt_template || row?.sender || list(row?.messages).some(message => message?.sender === "human"));
  const chat = claude || format === "chatgpt_export" || /(?:^|\/)conversations\.json$/i.test(name) ||
    items.some(row => row?.mapping || row?.messages || row?.author?.role || row?.role);
  if (chat) {
    const instructions = project => {
      const text = project?.project_instructions ?? project?.instructions ?? project?.prompt_template;
      if (typeof text === "string") add(text, { category: "convention" });
    };
    const message = row => {
      const msg = row?.message ?? row;
      const role = msg?.author?.role ?? msg?.role ?? msg?.sender;
      if (role !== "user" && role !== "human") return skip();
      add(messageText(msg), { conversation: true });
    };
    if (claude) {
      for (const project of list(data?.projects)) instructions(project);
      if (data?.conversations) instructions(data);
    }
    for (const item of items) {
      if (claude) {
        instructions(item);
        instructions(item?.project);
      }
      if (item?.mapping) Object.values(item.mapping).forEach(message);
      else if (item?.messages || item?.chat_messages) list(item.chat_messages ?? item.messages).forEach(message);
      else if (item?.author || item?.sender || item?.role) message(item);
    }
    return claude ? "claude" : "chatgpt_export";
  }
  const blasto = format === "blasto" || Array.isArray(data?.entries);
  const entries = Array.isArray(data) ? data : data?.entries;
  if (!Array.isArray(entries)) fail();
  for (const row of entries) {
    if (typeof row === "string") add(row, {}, true);
    else if (typeof row?.content === "string") {
      const meta = {};
      if (typeof row.category === "string") meta.category = redactContext(row.category, true);
      if (blasto && typeof row.pinned === "boolean") meta.pinned = row.pinned;
      if (blasto && ["global", "user"].includes(row.scope)) meta.scope = row.scope;
      add(row.content, meta, true);
    } else skip();
  }
  return blasto ? "blasto" : "json";
}

function decode(text, name, format, add, skip) {
  text = text.trim();
  if (!text) fail();
  const frontMatter = text.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/)?.[0];
  if (cursorFile.test(name) || (format === "cursor" && !/\.json$/i.test(name)) ||
      (format === "auto" && frontMatter && /^(?:description|globs|alwaysApply):/m.test(frontMatter))) {
    add(text.slice(frontMatter?.length ?? 0), { category: "convention" });
    return "cursor";
  }
  const required = /\.json$/i.test(name) || ["json", "blasto", "chatgpt_export"].includes(format);
  if (required || (/^[\[{]/.test(text) && !["text", "markdown", "chatgpt_memory"].includes(format))) {
    let data;
    try { data = JSON.parse(text); } catch { if (required) fail(); }
    if (data !== undefined) return readJson(data, format, name, add, skip);
  }
  add(text);
  if (format === "chatgpt" || format === "chatgpt_memory") return "chatgpt_memory";
  if (format === "claude") return "claude";
  const markdown = format === "markdown" || /\.md$/i.test(name) ||
    (format === "auto" && /^(?:#{1,6}|[-*+]|\d+\.)\s+/m.test(text));
  return markdown ? "markdown" : "text";
}

// Iterate instead of allocating every sentence of a large upload up front.
function* sentences(line, split) {
  if (!split) yield line;
  else for (const [part] of line.matchAll(/\S.*?(?:[.!?](?=\s)|$)/gs)) yield part;
}

export async function parseMemoryImport({ format = "auto", text, file, scope }, limits) {
  const rows = [];
  let skipped = 0, format_detected;
  const skip = () => { skipped++; };
  const add = (value, meta = {}, arrayItem = false) => {
    // Mask multiline key blocks before tokenizing or shortening any candidate.
    const masked = redactContext(value);
    const lines = arrayItem ? [[masked]] : masked.matchAll(/[^\r\n]+/g);
    for (const [raw] of lines) {
      const line = raw.trim();
      if (!line || /^#{1,6}(?:\s|$)|^---$/.test(line)) continue;
      for (const part of sentences(line, meta.conversation || line.length > limits.item)) {
        const candidate = part.replace(/^(?:>\s*)?(?:[-+*•]|\(?\d+[.)])\s+/, "")
          .replace(/^["'“‘]|["'”’]$/g, "").trim();
        if (!candidate) { skip(); continue; }
        within(rows.length + 1, limits.rows);
        rows.push({ ...meta, ...scrubMemory(candidate, scope === "global", limits.item) });
      }
    }
  };
  try {
    if (file) {
      within(file.size, limits.upload);
      const bytes = Buffer.from(await file.arrayBuffer());
      if (/\.zip$/i.test(file.name)) {
        for (const entry of members(bytes, limits)) {
          const found = decode(entry.text, entry.name, format, add, skip);
          format_detected ??= found;
        }
      } else format_detected = decode(decoder.decode(bytes), file.name, format, add, skip);
    } else {
      within(Buffer.byteLength(text), limits.text);
      format_detected = decode(text, "", format, add, skip);
    }
  } catch (error) {
    // In particular, JSON.parse can include unredacted user data in its message.
    fail(error.code === "too_large" ? "too_large" : "invalid_request");
  }
  const source = format_detected.startsWith("chatgpt") ? "chatgpt" :
    ["text", "markdown", "json"].includes(format_detected) ? "generic" : format_detected;
  return { format_detected, source, rows, skipped };
}
