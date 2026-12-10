const ALLOWED_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const ALLOWED_PATH_PREFIX = "/oauth/";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function allowedClientMetadataUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.port === "" && !url.username && !url.password && ALLOWED_HOSTS.has(url.hostname) && url.pathname.startsWith(ALLOWED_PATH_PREFIX) && !url.pathname.includes("..");
  } catch { return false; }
}

export async function fetchAllowedClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = input instanceof Request ? input.url : String(input);
  if (!allowedClientMetadataUrl(raw)) throw new TypeError("client metadata URL not allowed");
  const headers = new Headers(init?.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", "learn-mcp-step-05 (MCP client metadata fetch)");
  const response = await fetch(raw, { ...init, headers, redirect: "manual", signal: init?.signal ?? AbortSignal.timeout(5000) });
  // Only redirects are refused. 304 Not Modified is a valid conditional-request response, not a redirect.
  if (REDIRECT_STATUSES.has(response.status)) throw new TypeError("client metadata redirects are not followed");
  return response;
}
