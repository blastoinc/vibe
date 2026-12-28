// Smaller answers from the self-hosted servers. Cloudflare compresses for the Worker by itself.
// blasto/delivery.blasto decides which answers may be compressed and why most private ones may not.
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { contentHash } from "./assets.mjs";
import { ask } from "../blasto/facts.mjs";

// The best level (11) makes the files of a page another tenth smaller, but the first visitor after a start would wait 200 ms.
const quality = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };
const compress = { br: body => promisify(brotliCompress)(body, quality), gzip: promisify(gzip) };

/** The better of the two encodings that the browser accepts, or nothing. */
export function encodingFor(header = "") {
  const accepted = new Map(header.toLowerCase().split(",").map(part => {
    const [name, ...options] = part.split(";").map(text => text.trim());
    return [name, Number(options.find(option => option.startsWith("q="))?.slice(2) ?? 1)];
  }));
  return ["br", "gzip"].find(name => (accepted.get(name) ?? accepted.get("*") ?? 0) > 0);
}

// Public files and pages by content. An edited file gets a new entry, so the oldest ones go.
const kept = new Map(), maxKept = 200;
function keep(body, encoding) {
  const key = encoding + contentHash(body);
  if (!kept.has(key)) {
    const made = compress[encoding](body);
    kept.set(key, made);
    made.catch(() => kept.delete(key));
    if (kept.size > maxKept) kept.delete(kept.keys().next().value);
  }
  return kept.get(key);
}

const rules = new Map();
function ruleFor(req, res, size, isPublic) {
  const facts = { method: req.method, path: URL.parse(req.url, "http://localhost")?.pathname, type: res.getHeader("content-type"),
    size, public: isPublic, encoded: res.hasHeader("content-encoding"), site: req.headers["sec-fetch-site"],
    bearer: /^bearer /i.test(req.headers.authorization) };
  if (!isPublic) return ask("compression", facts);
  const key = facts.path + " " + size;
  if (!rules.has(key)) rules.set(key, ask("compression", facts));
  return rules.get(key);
}

async function finish(req, res, body) {
  const isPublic = String(res.getHeader("cache-control")).startsWith("public"), etag = res.getHeader("etag");
  const how = body && res.statusCode === 200 && ruleFor(req, res, Buffer.byteLength(body), isPublic);
  if (how || isPublic) res.appendHeader("Vary", "Accept-Encoding");
  // One tag now stands for the plain and the compressed file, so it is a weak one.
  if (isPublic && etag?.startsWith('"')) res.setHeader("ETag", "W/" + etag);
  const encoding = how && encodingFor(req.headers["accept-encoding"]);
  if (!encoding) return res.end(body);
  // The caller is done, as if the answer were already on its way.
  Object.defineProperty(res, "headersSent", { value: true });
  const plain = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const small = await (how === "keep" ? keep(plain, encoding) : compress[encoding](plain));
  res.setHeader("Content-Encoding", encoding);
  res.setHeader("Content-Length", small.length);
  res.end(small);
}

// Holds the headers back until the whole body is known. An event stream writes in parts and passes unchanged.
function prepare(req, res) {
  const release = () => { for (const name of ["writeHead", "write", "flushHeaders", "end"]) delete res[name]; };
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status;
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    return res;
  };
  for (const name of ["write", "flushHeaders"]) res[name] = (...values) => {
    release();
    return res[name](...values);
  };
  res.end = body => {
    release();
    finish(req, res, body).catch(error => res.destroy(error));
    return res;
  };
}

/** Put this around protect(), directly before listen. */
export const compressed = server => server.prependListener("request", prepare);
