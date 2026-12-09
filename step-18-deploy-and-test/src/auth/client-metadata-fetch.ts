import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { errorCode } from "../security/redact";

/**
 * How Better Auth downloads a Client ID Metadata Document (CIMD).
 *
 * With CIMD, an app such as Claude says "my client_id is
 * https://claude.ai/.../client.json", and our server fetches that URL to learn
 * the app's name and redirect URIs. Fetching a URL that a stranger chose is a
 * classic server-side request forgery (SSRF) risk, so Better Auth makes us
 * supply the fetch ourselves and asks it to:
 *   1. refuse special-use addresses (localhost, private ranges, cloud metadata),
 *   2. resolve the hostname once and pin that address, and
 *   3. refuse redirects.
 *
 * On Cloudflare Workers we can't do (2) ourselves: a Worker has no DNS API or
 * raw sockets for HTTPS, and `fetch` resolves names inside Cloudflare's network.
 * What makes this acceptable here: a Worker's `fetch` goes out to the public
 * Internet from Cloudflare's edge, so there is no private network of ours
 * behind it to reach. We still do every check we can, below.
 */
const MAX_BYTES = 64 * 1024; // metadata documents are small JSON files
const TIMEOUT_MS = 5_000;

// Hostnames that are never a public client's metadata host.
const BLOCKED_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.arpa)$/i;
// A literal IPv4 address, or any IPv6 address (always written in brackets in a URL).
const IP_LITERAL = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  // Better Auth turns any failure here into one generic message for the app,
  // so log what really happened (the URL is public: it's the app's client_id).
  try {
    const response = await fetchChecked(url, init);
    console.log(JSON.stringify({ event: "cimd_fetch", url: url.href, status: response.status, contentType: response.headers.get("content-type") }));
    return response;
  } catch (error) {
    // Our own refusals (CimdRefused) carry fixed wording with no secrets, so log
    // it: "Error" alone can't tell a redirect from an oversized document. Any
    // other error (the network) is logged by its code only (SECURITY.md R10).
    const reason = error instanceof CimdRefused ? error.message : undefined;
    console.error(JSON.stringify({ event: "cimd_fetch_failed", url: url.href, code: errorCode(error), reason }));
    throw error;
  }
};

/** A check of ours refused the document. Its message is ours, never the remote server's text. */
class CimdRefused extends Error {}

async function fetchChecked(url: URL, init: RequestInit | undefined): Promise<Response> {
  if (url.protocol !== "https:") throw new CimdRefused("Client metadata must be fetched over HTTPS.");
  if (url.username || url.password) throw new CimdRefused("Client metadata URLs must not contain credentials.");
  if (url.port && url.port !== "443") throw new CimdRefused("Client metadata must be served on the standard HTTPS port.");
  // "localhost." (with a trailing dot) is the same name as "localhost", so drop the dot before checking.
  const hostname = url.hostname.replace(/\.+$/, "");
  if (BLOCKED_HOST.test(hostname) || IP_LITERAL.test(hostname)) {
    throw new CimdRefused("Client metadata must be served from a public hostname, not an IP address or local name.");
  }

  // Stop at our own time limit, or earlier if Better Auth gives up first.
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(url, {
    ...init,
    method: "GET",
    redirect: "manual", // (3) never follow a redirect to somewhere else
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
  // 304 Not Modified is not a redirect: Better Auth caches the document and
  // asks again with If-None-Match, and a host with an ETag (chatgpt.com) answers
  // 304 when nothing changed. Better Auth handles that answer itself. Treating
  // 304 as a redirect broke ChatGPT's sign-in from the second fetch on.
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    // Only the target's origin and path: a query string could carry anything.
    const location = response.headers.get("location");
    let target = "?";
    try {
      if (location) {
        const to = new URL(location, url);
        target = to.origin + to.pathname;
      }
    } catch {
      target = "(not a URL)";
    }
    throw new CimdRefused(`Client metadata URLs must not redirect (HTTP ${response.status} to ${target}).`);
  }

  const body = await readAtMost(response, MAX_BYTES);
  return new Response(body, { status: response.status, headers: response.headers });
}

/** Reads the body in chunks and stops past `limit`, so a huge response can't exhaust the Worker's memory. */
async function readAtMost(response: Response, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new CimdRefused("Client metadata document is too large.");
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
