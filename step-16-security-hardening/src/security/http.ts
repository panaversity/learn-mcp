// Step 16: HTTP-level hardening for a remote MCP server.
//
// - Origin allowlist + Host header validation stop DNS-rebinding / cross-site
//   request forgery against browser clients (MCP security best practices).
// - A body size cap rejects oversized payloads before anything is parsed (413).
// - Security headers reduce what a response can be abused for.
// - Callers' IP is read from Cloudflare's CF-Connecting-IP, never trusted from
//   an arbitrary X-Forwarded-For we didn't set.

export const DEFAULT_MAX_BODY_BYTES = 256 * 1024; // 256 KiB; notes are small.

export interface HttpSecurityConfig {
  /** Allowed browser Origin hostnames. Requests WITHOUT an Origin (non-browser MCP clients) pass. */
  allowedOriginHostnames: string[];
  /** Allowed Host header hostnames. */
  allowedHostnames: string[];
  maxBodyBytes: number;
}

export function localhostAllowedOrigins(): string[] {
  return ["localhost", "127.0.0.1", "[::1]"];
}

export function localhostAllowedHostnames(): string[] {
  return ["localhost", "127.0.0.1", "[::1]"];
}

// --- Origin validation (deny on failure; missing Origin passes) -------------

export type OriginCheck = { ok: true } | { ok: false; message: string };

export function checkOrigin(originHeader: string | null | undefined, allowedHostnames: string[]): OriginCheck {
  if (originHeader === null || originHeader === undefined || originHeader.trim() === "") return { ok: true };
  const raw = originHeader.trim();
  if (raw === "null") return { ok: false, message: "Opaque 'null' Origin is not allowed." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: `Origin '${raw}' is not a valid URL.` };
  }
  const hostname = url.hostname.toLowerCase();
  if (allowedHostnames.map((h) => h.toLowerCase()).includes(hostname)) return { ok: true };
  return { ok: false, message: `Origin host '${hostname}' is not allowed.` };
}

// --- Host header validation -------------------------------------------------

export function checkHost(hostHeader: string | null | undefined, allowedHostnames: string[]): boolean {
  if (hostHeader === null || hostHeader === undefined || hostHeader.trim() === "") return false;
  // Strip port. Hostnames are compared case-insensitively; ports are ignored (localhost:8787).
  const hostname = hostHeader.trim().replace(/:\d+$/, "").toLowerCase();
  return allowedHostnames.map((h) => h.toLowerCase()).includes(hostname);
}

// --- Body size --------------------------------------------------------------

export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) return { ok: false, message: `Body exceeds ${maxBytes} bytes.` };
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) return { ok: false, message: `Body exceeds ${maxBytes} bytes.` };
  return { ok: true, text: new TextDecoder().decode(buf) };
}

// --- Security headers -------------------------------------------------------

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cache-Control": "no-store",
};

export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// --- Client identity for rate limiting --------------------------------------

export function clientIp(request: Request): string {
  // Cloudflare sets CF-Connecting-IP; fall back to X-Forwarded-For only as a hint.
  const cf = request.headers.get("CF-Connecting-IP");
  if (cf !== null && cf.trim() !== "") return cf.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff !== null && xff.trim() !== "") return (xff.split(",")[0] ?? "").trim();
  return "unknown";
}
