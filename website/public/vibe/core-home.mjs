// On a Blasto host, Core has the matching address. Anywhere else only the installation itself knows where Core is.
export function defaultCoreHome(hostname = globalThis.location?.hostname || "") {
  const domain = hostname.match(/(?:^|\.)((?:dev\.)?blasto\.dev)$/)?.[1];
  return domain && "https://core." + domain;
}
