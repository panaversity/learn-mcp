/**
 * Step 15: webhook delivery for the Events extension, done carefully.
 *
 * A webhook makes OUR server send a request to a URL that someone else chose.
 * Left unchecked, that is server-side request forgery (SSRF): a subscriber
 * could point it at an internal address (a cloud metadata service, a router's
 * admin page, localhost) and use our server to reach it. Cloudflare's own
 * network blocks some of these, but the bootcamp rule is to check ourselves
 * rather than rely on the platform. So, for every subscribe AND every send:
 *
 *   1. The URL must be https, on port 443, with no user name or password, and a
 *      public-looking host name (no localhost, no single-label name, no .local).
 *   2. Its host must resolve (DNS over HTTPS) only to public addresses: none
 *      in the IANA special-purpose ranges (private, loopback, link-local,
 *      carrier-grade NAT, documentation, multicast...), checked at send time
 *      too, because DNS can change after the subscription was made.
 *   3. Redirects are never followed (redirect: "manual"): a public URL that
 *      answers "302 to http://169.254.169.254/" gets nowhere.
 *
 * What this can't do: Workers' fetch() resolves the name again itself, so a
 * host that changes its DNS answer between our check and the connection (DNS
 * rebinding) could still slip through. A platform that let us connect to the
 * checked IP would close that gap; the spec asks for exactly that. NOTES.md
 * records it as a known limit.
 *
 * Every POST is signed the Standard Webhooks way the Events spec uses, so the
 * receiver can tell it really came from us, unchanged and recently:
 *   webhook-signature: v1,<base64 HMAC-SHA256(secret, id + "." + timestamp + "." + body)>
 */

/** What the network calls go through. The real ones by default; tests pass fakes. */
export type WebhookDeps = {
  fetch: typeof fetch;
  /** Every IPv4 and IPv6 address the host name resolves to. */
  resolve: (hostname: string) => Promise<string[]>;
  now: () => number;
};

export const SEND_TIMEOUT_MS = 5_000;
const MAX_URL_LENGTH = 2048;

/** A URL a webhook may not use, with a reason the client can act on. */
export class CallbackUrlRefused extends Error {}

/** Step 1: the URL's own shape. Returns the parsed URL, or throws CallbackUrlRefused. */
export function checkCallbackUrl(raw: string): URL {
  if (raw.length > MAX_URL_LENGTH) throw new CallbackUrlRefused("The webhook URL is too long.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CallbackUrlRefused("The webhook URL isn't a valid URL.");
  }
  if (url.protocol !== "https:") throw new CallbackUrlRefused("The webhook URL must use https.");
  if (url.username || url.password) throw new CallbackUrlRefused("The webhook URL may not contain a user name or password.");
  if (url.port && url.port !== "443") throw new CallbackUrlRefused("The webhook URL must use the standard https port (443).");
  const host = url.hostname.toLowerCase();
  if (isIpLiteral(host)) {
    if (isSpecialUseAddress(stripBrackets(host))) throw new CallbackUrlRefused("The webhook URL points at a private or reserved address.");
    return url;
  }
  if (!host.includes(".")) throw new CallbackUrlRefused("The webhook URL needs a full public host name.");
  const blockedSuffixes = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp", ".test", ".invalid", ".example"];
  if (host === "localhost" || blockedSuffixes.some((s) => host.endsWith(s))) {
    throw new CallbackUrlRefused("The webhook URL's host is not a public name.");
  }
  return url;
}

/** Step 2: every address the host resolves to must be public. Throws CallbackUrlRefused otherwise. */
export async function checkCallbackAddresses(url: URL, deps: WebhookDeps): Promise<void> {
  const host = stripBrackets(url.hostname.toLowerCase());
  const addresses = isIpLiteral(url.hostname) ? [host] : await deps.resolve(host);
  if (addresses.length === 0) throw new CallbackUrlRefused("The webhook URL's host name doesn't resolve.");
  if (addresses.some(isSpecialUseAddress)) throw new CallbackUrlRefused("The webhook URL's host resolves to a private or reserved address.");
}

/** Resolves A and AAAA records through Cloudflare's DNS over HTTPS (JSON) service. */
export async function resolveWithDoh(hostname: string): Promise<string[]> {
  const answers = await Promise.all(
    (["A", "AAAA"] as const).map(async (type) => {
      const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`);
      const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
      // 1 = A, 28 = AAAA. CNAME records (5) are followed by the resolver; we keep only addresses.
      return (body.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
    }),
  );
  return answers.flat();
}

export const defaultDeps: WebhookDeps = { fetch: (...args) => fetch(...args), resolve: resolveWithDoh, now: () => Date.now() };

// ---- Addresses ------------------------------------------------------------

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function isIpLiteral(host: string): boolean {
  const h = stripBrackets(host);
  return parseIpv4(h) !== null || h.includes(":");
}

function parseIpv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

/** Expands an IPv6 address into its eight 16-bit groups, or null if it isn't one. */
function parseIpv6(s: string): number[] | null {
  let text = s.split("%")[0]!; // drop a zone id
  // An embedded IPv4 tail (::ffff:10.0.0.1) becomes two groups.
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const four = parseIpv4(v4[1]!);
    if (!four) return null;
    text = text.slice(0, -v4[1]!.length) + `${((four[0]! << 8) | four[1]!).toString(16)}:${((four[2]! << 8) | four[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

/** IPv4 ranges from the IANA special-purpose registry (and multicast/reserved). */
const V4_BLOCKED: Array<[number[], number]> = [
  [[0, 0, 0, 0], 8], [[10, 0, 0, 0], 8], [[100, 64, 0, 0], 10], [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16], [[172, 16, 0, 0], 12], [[192, 0, 0, 0], 24], [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24], [[192, 168, 0, 0], 16], [[198, 18, 0, 0], 15], [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24], [[224, 0, 0, 0], 4], [[240, 0, 0, 0], 4],
];

function inV4Range(ip: number[], [base, bits]: [number[], number]): boolean {
  const toInt = (a: number[]) => ((a[0]! << 24) | (a[1]! << 16) | (a[2]! << 8) | a[3]!) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
}

/** True for any address a webhook must never reach. Anything unparseable counts as blocked. */
export function isSpecialUseAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return V4_BLOCKED.some((r) => inV4Range(v4, r));
  const g = parseIpv6(address);
  if (!g) return true;
  const allZeroUpTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (allZeroUpTo(8)) return true; // ::
  if (allZeroUpTo(7) && g[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge the IPv4 address inside.
  if (allZeroUpTo(5) && (g[5] === 0xffff || g[5] === 0)) {
    return isSpecialUseAddress(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // 64:ff9b::/96 NAT64
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1]! < 0x200) return true; // 2001::/23 IETF protocol assignments
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x2002) return true; // 6to4, can wrap any IPv4 address
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

// ---- Signing --------------------------------------------------------------

/** The secret a client gives: "whsec_" plus base64 of 24 to 64 random bytes. */
export const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9+/]+={0,2}$/;

export function secretBytes(secret: string): Uint8Array | null {
  if (!WEBHOOK_SECRET.test(secret)) return null;
  try {
    const bytes = Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
    return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  }
}

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

/** The webhook-signature header value for one message. */
export async function signWebhook(secret: string, webhookId: string, timestamp: number, body: string): Promise<string> {
  const keyBytes = secretBytes(secret);
  if (!keyBytes) throw new Error("Invalid webhook secret.");
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${webhookId}.${timestamp}.${body}`));
  return `v1,${toBase64(mac)}`;
}

// ---- Sending --------------------------------------------------------------

export type SendOutcome =
  | { ok: true }
  /** retryable: worth trying again later (5xx, timeout, network). gone: the receiver said 410, so stop for good. */
  | { ok: false; retryable: boolean; gone?: true; reason: string };

/**
 * POSTs one signed JSON body to a webhook URL, after checking the URL and its
 * addresses again. `webhookId` stays the same on every retry of the same
 * event, so the receiver can drop a copy it already processed.
 */
export async function sendWebhook(
  target: { url: string; secret: string; subscriptionId: string },
  webhookId: string,
  body: unknown,
  deps: WebhookDeps = defaultDeps,
): Promise<SendOutcome & { response?: Response }> {
  let url: URL;
  try {
    url = checkCallbackUrl(target.url);
    await checkCallbackAddresses(url, deps);
  } catch (error) {
    if (error instanceof CallbackUrlRefused) return { ok: false, retryable: false, reason: `refused: ${error.message}` };
    return { ok: false, retryable: true, reason: "dns_failed" };
  }

  const text = JSON.stringify(body);
  const timestamp = Math.floor(deps.now() / 1000);
  let response: Response;
  try {
    response = await deps.fetch(url.toString(), {
      method: "POST",
      redirect: "manual", // never follow: a redirect could lead anywhere
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "user-agent": "learn-mcp-step-16-events/1.0",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(target.secret, webhookId, timestamp, text),
        "x-mcp-subscription-id": target.subscriptionId,
      },
      body: text,
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, retryable: true, reason: timedOut ? "timeout" : "connection_failed" };
  }

  const status = response.status;
  if (status >= 200 && status < 300) return { ok: true, response };
  if (status >= 300 && status < 400) return { ok: false, retryable: false, reason: "redirect_not_followed" };
  if (status === 410) return { ok: false, retryable: false, gone: true, reason: "http_410" };
  if (status === 413) return { ok: false, retryable: false, reason: "http_413" };
  // 408, 425, 429 and 5xx may pass later; other 4xx won't.
  const retryable = status >= 500 || status === 408 || status === 425 || status === 429;
  return { ok: false, retryable, reason: status >= 500 ? "http_5xx" : "http_4xx" };
}

/**
 * The spec's endpoint verification, before a subscription is activated: we
 * POST {"type":"verification","challenge":<nonce>} (signed like any event), and
 * the receiver must echo {"challenge":<nonce>} in a 2xx answer. This proves the
 * URL's owner agreed to receive events, so nobody can aim our deliveries at
 * someone else's server.
 */
export async function verifyEndpoint(
  target: { url: string; secret: string; subscriptionId: string },
  deps: WebhookDeps = defaultDeps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const challenge = crypto.randomUUID();
  const sent = await sendWebhook(target, `msg_verify_${crypto.randomUUID()}`, { type: "verification", challenge }, deps);
  if (!sent.ok) return { ok: false, reason: sent.reason };
  try {
    const echoed = (await sent.response!.json()) as { challenge?: unknown };
    if (typeof echoed.challenge === "string" && timingSafeEqual(echoed.challenge, challenge)) return { ok: true };
  } catch {
    // not JSON: falls through to challenge_failed
  }
  return { ok: false, reason: "challenge_failed" };
}

function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}
