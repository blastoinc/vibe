import { randomUUID } from "node:crypto";
import { checkIn, credential, denial, failure, post } from "./check-in.mjs";
export { verifyOffline } from "./check-in.mjs";
import { ask, plain } from "../blasto/facts.mjs";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function config({ env = process.env, dataDir = ".blasto", fetch = globalThis.fetch } = {}) {
  return { env, fetch, dataDir, key: env.BLASTO_LICENSE_KEY?.trim(),
    activation: join(dataDir, "license.json") };
}

function read(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function save(settings, file, value) {
  mkdirSync(settings.dataDir, { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function offer(result, env) {
  if (result?.valid !== true) return result;
  let upgrade_url = "https://blasto.dev/";
  try {
    const url = new URL(env.BLASTO_UPGRADE_URL || upgrade_url);
    if (url.protocol === "https:" && !url.username && !url.password) upgrade_url = url.href;
  } catch { /* Keep the public site. */ }
  const offered = { ...result, pricing_announced: env.BLASTO_PRICING_ANNOUNCED === "true", upgrade_url };
  return Object.defineProperty(offered, "instance_urls", { value: result.instance_urls });
}

export async function getLicenseStatus(options) {
  const settings = config(options);
  return offer(await checkIn({ ...settings, liveOnly: options?.liveOnly }, settings.key || read(settings.activation)?.key), settings.env);
}

export async function allowRequest(req, res, options) {
  let result;
  try { result = await getLicenseStatus(options); }
  catch { result = failure("unavailable"); }
  if (result.valid) {
    req.license = result;
    return true;
  }
  const { status, body } = denial(result, req.headers["accept-language"]);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
  return false;
}

export async function activateLicense(key, options) {
  const settings = config(options);
  if (settings.key) return failure("environment_key");
  if (!credential(key)) return failure("invalid");
  const result = await checkIn({ ...settings, liveOnly: true }, key.trim());
  if (result.valid) save(settings, settings.activation, { key: key.trim() });
  return offer(result, settings.env);
}

export async function redeemCode(code, options) {
  const settings = config(options);
  if (settings.key) return failure("environment_key");
  if (!settings.env.BLASTO_ADMIN_URL) return failure("admin_required");
  if (!credential(code)) return failure("invalid");
  const data = await post(settings, "redeem", { code: code.trim() });
  if (data.code === "LICENSE_SUSPENDED") return data;
  if (data.status === "unavailable") return failure("unavailable");
  if (data.ok === false || data.valid === false) return failure("invalid");
  return activateLicense(data.license_key, options);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 16384) return null;
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks)); }
  catch { return null; }
}

// Mount behind the host's admin authorization. Return false for unrelated routes.
export async function handleLicenseRequest(req, res, options) {
  const { action, method } = JSON.parse(plain("licenseRoute", req.url.split("?")[0]));
  if (!action) return false;
  function send(requested, result) {
    const code = Number(ask("licenseAnswer", { requested: requested && String(requested),
      code: result.code, status: result.status, valid: result.valid }));
    if (code === 402) result = denial(result, req.headers["accept-language"]).body;
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(result));
    return true;
  }
  try {
    if (req.method !== method) {
      res.setHeader("Allow", method);
      return send(405, failure("method_not_allowed"));
    }
    if (action === "status") {
      const liveOnly = new URLSearchParams(req.url.split("?")[1]).has("refresh");
      return send(200, await getLicenseStatus({ ...options, liveOnly }));
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      return send(415, failure("json_required"));
    }
    const body = await readBody(req);
    if (!body) return send(400, failure("invalid_json"));
    const result = action === "activate" ? await activateLicense(body?.license_key, options)
      : await redeemCode(body?.code, options);
    return send(undefined, result);
  } catch {
    return send(500, failure("internal_error"));
  }
}

// Install before listen on the single-handler Node servers.
export function protect(server, options) {
  const [handler] = server.listeners("request");
  server.off("request", handler);
  return server.on("request", async (req, res) => {
    if (await allowRequest(req, res, options)) return handler.call(server, req, res);
  });
}
