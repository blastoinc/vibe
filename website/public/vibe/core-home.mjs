// Core links follow the same production or development host as the app switcher.
export function defaultCoreHome(hostname = globalThis.location?.hostname || "") {
  const managed = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.vibe\.blasto\.dev$/i.exec(hostname);
  if (managed) return "https://" + managed[1].toLowerCase() + ".core.blasto.dev";
  const domain = /(^|\.)dev\.blasto\.dev$/.test(hostname) ? "dev.blasto.dev" : "blasto.dev";
  return "https://core." + domain;
}
