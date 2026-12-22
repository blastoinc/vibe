import { checkIn, denial } from "./check-in.mjs";

export default {
  async fetch(request, env) {
    const result = await checkIn({ env });
    if (result.valid) return env.VIBE_ORIGIN.fetch(request);
    const { body, status } = denial(result, request.headers.get("accept-language"));
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  },
};
