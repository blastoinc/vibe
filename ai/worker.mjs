export default {
  fetch: (request, env) => env.VIBE_ORIGIN.fetch(request),
};
