// A launcher that has just confirmed a session tells the workspace server in the same process who it is, so one request
// asks only once. Each pass is a random one-request key. A key that a visitor makes up opens nothing.
import { randomUUID } from "node:crypto";

export const passHeader = "x-vibe-session-pass";

export function sessionPasses() {
  const open = new Map();
  return {
    issue(email) {
      const key = randomUUID();
      open.set(key, email);
      return { key, end: () => open.delete(key) };
    },
    email: headers => open.get(headers.get(passHeader)),
  };
}
