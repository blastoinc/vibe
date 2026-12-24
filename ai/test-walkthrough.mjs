import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVibe } from "./server.mjs";
import { acknowledgeCoreWalkthrough, acknowledgeSignedIn, acknowledgeStartup, resetWalkthroughAcks } from "./walkthrough.mjs";

const email = "owner@example.org";
const env = {
  CORE_URL: "https://core.example.org",
  VIBE_CORE_USER_TOKENS: JSON.stringify({ [email]: "personal" }),
};

function recorder(reply) {
  const calls = [];
  return {
    calls,
    send: async (url, init) => {
      calls.push({
        path: url.pathname + url.search,
        method: init.method,
        auth: init.headers.Authorization,
        body: init.body && JSON.parse(init.body),
      });
      return reply(url, init, calls);
    },
  };
}

test("posts the vibe client after a successful Core state check", async () => {
  resetWalkthroughAcks();
  const core = recorder(() => Response.json({ ok: true }));
  await acknowledgeCoreWalkthrough({ env, send: core.send, token: "personal" });
  assert.deepEqual(core.calls, [
    { path: "/api/state?project=default", method: "GET", auth: "Bearer personal", body: undefined },
    { path: "/api/setup/walkthrough/progress", method: "POST", auth: "Bearer personal", body: { client: "vibe" } },
  ]);
});

test("sends the acknowledgment once per Core token", async () => {
  resetWalkthroughAcks();
  const core = recorder(() => Response.json({ ok: true }));
  await acknowledgeCoreWalkthrough({ env, send: core.send, token: "personal" });
  await acknowledgeCoreWalkthrough({ env, send: core.send, token: "personal" });
  await acknowledgeSignedIn({ env, send: core.send }, email);
  assert.equal(core.calls.length, 2);
});

test("skips Core when the URL or token is missing", async () => {
  resetWalkthroughAcks();
  const core = recorder(() => Response.json({ ok: true }));
  await acknowledgeCoreWalkthrough({ env: {}, send: core.send, token: "personal" });
  await acknowledgeSignedIn({ env: { CORE_URL: env.CORE_URL }, send: core.send }, email);
  await acknowledgeStartup({ env: { CORE_URL: env.CORE_URL }, send: core.send, service: true });
  assert.equal(core.calls.length, 0);
});

test("ignores a missing walkthrough, a 404 and a network error", async () => {
  resetWalkthroughAcks();
  const missing = recorder(url => url.pathname === "/api/state"
    ? Response.json({ ok: true })
    : Response.json({ error: "missing" }, { status: 404 }));
  await acknowledgeCoreWalkthrough({ env, send: missing.send, token: "personal" });
  assert.equal(missing.calls.at(-1).path, "/api/setup/walkthrough/progress");

  resetWalkthroughAcks();
  const offline = recorder(() => { throw Error("offline"); });
  await acknowledgeCoreWalkthrough({ env, send: offline.send, token: "personal" });
  assert.equal(offline.calls.length, 1);
});

test("login and session checks stay available when Core fails", async () => {
  resetWalkthroughAcks();
  const dir = mkdtempSync(join(tmpdir(), "vibe-walkthrough-"));
  const file = join(dir, "accounts.json");
  const app = createVibe({
    env: { ...env, BLASTO_INVITE_CODES: "CI-CODE", VIBE_OWNER_KEY: "bootstrap" },
    file,
    async sendCore() { throw Error("offline"); },
  });
  async function call(path, data, status = 200, bearer) {
    const req = Readable.from(data ? [JSON.stringify(data)] : []);
    req.method = data ? "POST" : "GET";
    req.url = "/api/" + path;
    req.headers = { "content-type": "application/json", authorization: bearer && "Bearer " + bearer };
    const res = { statusCode: 200, setHeader() {}, end(text) { this.body = JSON.parse(text); } };
    await app.server.listeners("request")[0](req, res);
    assert.equal(res.statusCode, status, path);
    return res.body;
  }
  try {
    const login = { email, password: "correct horse battery", mobile: true };
    const { token } = await call("auth/signup", { ...login, token: "bootstrap", invite_code: "ci-code" });
    assert.equal((await call("auth/me", null, 200, token)).user.email, email);
    await call("auth/login", login);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
