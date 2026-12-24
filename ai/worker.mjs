import { licensed } from "../blasto/policy.mjs";

export default {
  async fetch(request, env) {
    const { action, response } = await licensed(request, env, true);
    if (action === "origin") return env.VIBE_ORIGIN.fetch(request);
    return response;
  },
};
