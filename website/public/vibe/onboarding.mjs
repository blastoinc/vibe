// A missing or empty response is never proof of readiness.
export function setupComplete(walk) {
  return Array.isArray(walk?.steps) && walk.steps.some(step => step.status === "complete") &&
    walk.steps.every(step => step.status === "complete" || step.status === "optional");
}

export function shouldOpenWorkspace(user, walk, { pathname, search, hash }) {
  const query = new URLSearchParams(search);
  return !!user && pathname === "/" && query.get("settings") !== "1" && !query.has("help") &&
    !query.has("sso_error") && !hash && (walk?.dismissed === true || setupComplete(walk));
}
