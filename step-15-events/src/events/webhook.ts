// Step 15 webhook delivery (MCP Events "webhook" mode). Hardened per spec:
//  - callback URL MUST be https:// (no non-https, no userinfo, no redirects followed)
//  - SSRF: reject loopback / private / link-local / unique-local / multicast / unspecified hosts + internal names
//    (syntactic check + reject literal private IPs; see NOTES for the DNS-rebinding limitation on Workers)
//  - Standard Webhooks HMAC-SHA256 signature (`webhook-id`, `webhook-timestamp`, `webhook-signature v1,<base64>`)
//  - per-subscription `whsec_` secret (base64 24..64 bytes); never logged
//  - endpoint verification challenge before activating delivery; constant-time compare
//  - delivery status reported as fixed categories, never raw endpoint bodies/status (no response oracle)
//  - bounded retry; `410 Gone` = non-retryable; `413` = non-retryable; `2xx` = ack
import { WEBHOOK_MAX_ATTEMPTS, type EventOccurrence, type EventTenantEnvelope, EVENTS_ERROR, EventsError } from "./events.js";
import type { EventSubscriptionRow } from "./store.js";

export type WebhookFailureReason = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";
export interface WebhookResult { ok: boolean; reason?: WebhookFailureReason; retryable: boolean; }

// ------------------------------------------------------------ URL safety ----
const BLOCKED_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".lan", ".corp"];

export function isHttpsWebhookUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password) return false;          // no userinfo
  if (u.hostname.length === 0) return false;
  return !isBlockedHost(u.hostname);
}

/** Reject hosts that are not globally routable (IANA special-purpose) or look internal. */
export function isBlockedHost(hostRaw: string): boolean {
  let h = hostRaw.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1); // bracketed IPv6
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  for (const s of BLOCKED_SUFFIXES) if (h.endsWith(s)) return true;
  if (h === "") return true;
  // A bare single-label host (no dot) is not a public name (e.g. `metadata`, `router`).
  const isIp = isIpv4(h) || isIpv6(h);
  if (!isIp && !h.includes(".")) return true;
  if (isIpv4(h) && isPrivateIpv4(h)) return true;
  if (isIpv6(h) && isPrivateIpv6(h)) return true;
  // cloud metadata endpoints by name
  if (h === "metadata.google.internal" || h === "metadata" || h === "169.254.169.254") return true;
  return false;
}

function isIpv4(h: string): boolean { const p = h.split("."); return p.length === 4 && p.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255); }
function isPrivateIpv4(h: string): boolean {
  const [a, b] = h.split(".").map(Number);
  if (a === 0) return true;                         // 0.0.0.0/8
  if (a === 10) return true;                        // 10/8
  if (a === 127) return true;                       // loopback 127/8
  if (a === 169 && b === 254) return true;          // link-local 169.254/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true;          // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true;// CGNAT 100.64/10
  if (a === 192 && b === 0) return true;            // 192.0.0/24, 192.0.2/24 TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18/15
  if (a === 198 && b === 51) return true;           // TEST-NET-2 198.51.100/24
  if (a === 203 && b === 0) return true;            // TEST-NET-3 203.0.113/24
  if (a >= 224) return true;                        // multicast 224/4 + reserved 240/4 + 255.255.255.255
  return false;
}
function isIpv6(h: string): boolean { return h.includes(":") && /^[0-9a-f:.]+$/i.test(h); }
function isPrivateIpv6(h: string): boolean {
  const x = h.toLowerCase();
  if (x === "::1" || x === "::" || x === "::0") return true;   // loopback / unspecified
  if (x.startsWith("fe80")) return true;                        // link-local fe80::/10
  if (x.startsWith("fc") || x.startsWith("fd")) return true;    // unique local fc00::/7
  if (x.startsWith("ff")) return true;                          // multicast
  if (x.startsWith("::ffff:")) {                                // IPv4-mapped
    const v4 = x.slice(7); if (isIpv4(v4) && isPrivateIpv4(v4)) return true;
  }
  if (x.startsWith("64:ff9b::")) return true;                   // NAT64
  return false;
}

/** Validate callback URL; throw EventsError(InvalidParams). Used at subscribe AND re-checked at delivery time. */
export function requireValidWebhookUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.url must be a valid URL"); }
  if (u.protocol !== "https:") throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.url must use https");
  if (u.username || u.password) throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.url must not contain credentials");
  if (isBlockedHost(u.hostname)) throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.url host is not allowed (private/loopback/internal)");
  return u.toString();
}

// ------------------------------------------------------------ secret ----
const SECRET_PREFIX = "whsec_";
/** Standard Webhooks symmetric secret: `whsec_` + base64(24..64 random bytes). */
export function validateWebhookSecret(secret: string): Uint8Array {
  if (typeof secret !== "string" || !secret.startsWith(SECRET_PREFIX)) throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.secret must be `whsec_` + base64");
  let bytes: Uint8Array;
  try { bytes = base64Decode(secret.slice(SECRET_PREFIX.length)); } catch { throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.secret is not valid base64"); }
  if (bytes.length < 24 || bytes.length > 64) throw new EventsError(EVENTS_ERROR.InvalidParams, "delivery.secret must decode to 24..64 bytes");
  return bytes;
}

// ------------------------------------------------------------ signing ----
export async function hmacSha256Base64(key: Uint8Array, message: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(message));
  return base64Encode(new Uint8Array(sig));
}

/** `webhook-signature`: `v1,<base64 HMAC-SHA256(secret, webhook-id + "." + webhook-timestamp + "." + rawBody)>`. */
export async function signWebhook(secretB64: string, webhookId: string, timestampSec: number, rawBody: string): Promise<string> {
  const key = base64Decode(secretB64.slice(SECRET_PREFIX.length));
  const sig = await hmacSha256Base64(key, `${webhookId}.${timestampSec}.${rawBody}`);
  return `v1,${sig}`;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a); const bb = new TextEncoder().encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0; for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

// ------------------------------------------------------------ ids ----
/** Deterministic subscription id over `(principal, delivery.url, name, arguments)`. Principal = `<orgId>:<userId>`. */
export async function deriveSubscriptionId(principal: string, url: string, name: string, args: unknown): Promise<string> {
  const canonical = canonicalJson(args ?? {});
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${principal}\n${url}\n${name}\n${canonical}`));
  return "sub_" + base64UrlEncode(new Uint8Array(digest)).slice(0, 24);
}

export function canonicalJson(v: unknown): string {
  // stable key ordering for canonical-JSON equality of `arguments`.
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson((v as Record<string, unknown>)[k])).join(",") + "}";
}

// ------------------------------------------------------------ verification ----
/** POST a signed `{"type":"verification","challenge":nonce}`; require 2xx echo `{"challenge":nonce}` (constant-time). */
export async function verifyWebhookEndpoint(url: string, secretB64: string, subscriptionId: string, signal?: AbortSignal): Promise<WebhookResult> {
  // re-check SSRF at verification time (we also re-check at every delivery).
  if (!isHttpsWebhookUrl(url)) return { ok: false, reason: "challenge_failed", retryable: false };
  const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
  const body = JSON.stringify({ type: "verification", challenge });
  const res = await postSigned(url, body, secretB64, subscriptionId, signal);
  if (!res.ok) return { ok: false, reason: res.reason ?? "challenge_failed", retryable: res.retryable };
  // read 2xx body, expect `{"challenge": "<nonce>"}` echoed.
  let echoed = ""; try { const j = JSON.parse(res.body ?? ""); echoed = typeof j?.challenge === "string" ? j.challenge : ""; } catch { /* not json */ }
  if (!timingSafeEqual(echoed, challenge)) return { ok: false, reason: "challenge_failed", retryable: false };
  return { ok: true, retryable: false };
}

// ------------------------------------------------------------ delivery ----
export interface DeliverInput {
  url: string; secretB64: string; subscriptionId: string;
  occurrence: EventOccurrence;            // event body (no top-level `type`)
  /** envelope NOT sent to the client payload; `data` carries no org; we don't leak. */
}
export async function deliverWebhook(sub: EventSubscriptionRow, occ: EventOccurrence, _env: EventTenantEnvelope, signal?: AbortSignal): Promise<WebhookResult> {
  // SSRF re-check at DELIVERY time (DNS rebinding defence; see NOTES on Workers `connect` limitation).
  if (!isHttpsWebhookUrl(sub.callback_url)) return { ok: false, reason: "challenge_failed", retryable: false };
  const body = JSON.stringify({ eventId: occ.eventId, name: occ.name, timestamp: occ.timestamp, data: occ.data, cursor: occ.cursor });
  return postSigned(sub.callback_url, body, sub.secret, sub.id, signal);
}

interface PostResult extends WebhookResult { body?: string; }
async function postSigned(url: string, body: string, secretB64: string, subscriptionId: string, signal?: AbortSignal): Promise<PostResult> {
  const webhookId = "msg_" + base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const timestampSec = Math.floor(Date.now() / 1000);
  const signature = await signWebhook(secretB64, webhookId, timestampSec, body);
  let key: Uint8Array;
  try { key = base64Decode(secretB64.slice(SECRET_PREFIX.length)); void key; } catch { return { ok: false, reason: "challenge_failed", retryable: false }; }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestampSec),
        "webhook-signature": signature,
        "X-MCP-Subscription-Id": subscriptionId,
      },
      body,
      redirect: "manual",          // MUST NOT follow redirects (a redirect can target an internal address)
      signal,
    });
    // 3xx => not followed; treat as failure (not ack).
    if (res.status >= 300 && res.status < 400) return { ok: false, reason: "http_4xx", retryable: false };
    if (res.status === 410 || res.status === 413) return { ok: false, reason: "http_4xx", retryable: false }; // non-retryable
    if (res.status >= 200 && res.status < 300) { let t = ""; try { t = await res.text(); } catch { /* ignore */ } return { ok: true, retryable: false, body: t }; }
    if (res.status >= 500) return { ok: false, reason: "http_5xx", retryable: true };
    return { ok: false, reason: "http_4xx", retryable: false }; // 4xx (not 410/413): not retryable
  } catch (e) {
    // do not leak endpoint details; fixed category only.
    const name = (e as { name?: string })?.name ?? "";
    if (name === "AbortError" || name === "TimeoutError") return { ok: false, reason: "timeout", retryable: true };
    if (/tls|certificate|ssl/i.test(String((e as Error)?.message ?? ""))) return { ok: false, reason: "tls_error", retryable: true };
    return { ok: false, reason: "connection_refused", retryable: true };
  }
}

/** Bounded retry wrapper. `maxAttempts` caps total tries; caller also has queue redelivery. */
export async function deliverWithRetry(fn: () => Promise<WebhookResult>, maxAttempts = WEBHOOK_MAX_ATTEMPTS): Promise<WebhookResult> {
  let last: WebhookResult = { ok: false, retryable: true };
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    last = await fn();
    if (last.ok || !last.retryable) return last;
  }
  return last;
}

// ------------------------------------------------------------ base64 ----
export function base64Encode(bytes: Uint8Array): string { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
export function base64UrlEncode(bytes: Uint8Array): string { return base64Encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""); }
export function base64Decode(s: string): Uint8Array { const bin = atob(s); return Uint8Array.from(bin, (c) => c.charCodeAt(0)); }
