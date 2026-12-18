const CLAUDE_ORIGIN = "https://claude.ai";
const CHATGPT_ORIGIN = "https://chatgpt.com";

function isAllowedClientMetadataPath(url: URL): boolean {
  if (url.origin === CLAUDE_ORIGIN) {
    return (
      url.pathname === "/oauth/mcp-oauth-client-metadata" ||
      url.pathname === "/api/oauth/mcp-oauth-client-metadata"
    );
  }

  if (url.origin === CHATGPT_ORIGIN) {
    return /^\/oauth\/(?:client|[a-zA-Z0-9_-]+\/client)\.json$/.test(url.pathname);
  }

  return false;
}

export function isAllowedCimdDocumentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === "" &&
      isAllowedClientMetadataPath(url)
    );
  } catch {
    return false;
  }
}

function isAllowedFetchUrl(url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  if (url.origin === CLAUDE_ORIGIN) {
    return (
      url.pathname === "/oauth/mcp-oauth-client-metadata" ||
      url.pathname === "/api/oauth/mcp-oauth-client-metadata" ||
      /\/jwks\.json$/.test(url.pathname)
    );
  }
  if (url.origin === CHATGPT_ORIGIN) {
    return (
      isAllowedClientMetadataPath(url) ||
      url.pathname === "/oauth/jwks.json"
    );
  }
  return false;
}

export async function fetchCimdResource(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

  if (!isAllowedFetchUrl(url) || (method !== "GET" && method !== "HEAD")) {
    throw new Error("CIMD fetch blocked by the client metadata origin allowlist.");
  }

  return fetch(input, {
    ...init,
    method,
    redirect: "manual"
  });
}
