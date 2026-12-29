// Core links follow the same production or development host as the app switcher.
export function defaultCoreHome(hostname = globalThis.location?.hostname || "") {
  const domain = /(^|\.)dev\.blasto\.dev$/.test(hostname) ? "dev.blasto.dev" : "blasto.dev";
  return "https://core." + domain;
}
