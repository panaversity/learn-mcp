import type { EventOccurrence } from "./events";

/**
 * Webhook delivery: the server POSTs events to a client-supplied URL, signed so
 * the receiver can prove the delivery came from us and was not changed.
 *
 * Two checks happen here because a platform (or its fetch) is not a security
 * boundary we can rely on:
 * - the URL must be https and must not point at a private or local address;
 * - redirects are never followed, because a 30x could send us somewhere the
 *   first check never saw.
 *
 * Limitation, recorded in NOTES.md: Workers cannot resolve DNS before
 * connecting, so a hostname that passes these checks could still resolve to a
 * private address (DNS rebinding). We reject what is visible in the URL
 * (IP literals, local names) and document the rest.
 */

/** A webhook endpoint we have to reach. */
export type WebhookTarget = {
  subscriptionKey: string;
  subscriptionId: string;
  url: string;
  secret: string;
};

export type WebhookCheck = { ok: true; url: URL } | { ok: false; reason: string };

const BLOCKED_HOSTS = new Set(["localhost", "local", "internal", "metadata", "metadata.google.internal"]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"];

/** Reject IPv4 literals in private, loopback, link-local, shared or reserved space. */
function ipv4Problem(host: string): string | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return "invalid_ip";
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return "private";
  if (a === 169 && b === 254) return "link_local";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "shared";
  if (a === 192 && b === 0) return "reserved";
  if (a === 198 && (b === 18 || b === 19)) return "benchmark";
  if (a === 198 && b === 51) return "documentation";
  if (a === 203 && b === 0) return "documentation";
  if (a >= 224) return "multicast_or_reserved";
  return null;
}

/** Reject IPv6 literals in loopback, unique-local, link-local or mapped-private space. */
function ipv6Problem(host: string): string | null {
  if (!host.includes(":")) return null;
  if (host === "::" || host === "::1") return "loopback";

  const first = host.split(":")[0] ?? "";
  if (/^f[cd]/i.test(first)) return "unique_local";
  if (/^fe[89ab]/i.test(first)) return "link_local";

  // IPv4-mapped addresses, dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1).
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
  if (dotted) return ipv4Problem(dotted[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hex) {
    const high = Number.parseInt(hex[1]!, 16);
    const low = Number.parseInt(hex[2]!, 16);
    return ipv4Problem(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return null;
}

/**
 * Validate a callback URL. Used at subscribe time and again right before every
 * delivery, because the stored value could be old or edited.
 */
export function checkWebhookUrl(raw: string): WebhookCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https_required" };
  if (url.username || url.password) return { ok: false, reason: "userinfo_not_allowed" };

  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, reason: "host_required" };
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: "private_host" };
  }
  const ipProblem = ipv4Problem(host) ?? ipv6Problem(host);
  if (ipProblem) return { ok: false, reason: `private_host:${ipProblem}` };

  return { ok: true, url };
}

/**
 * A Standard Webhooks secret: `whsec_` followed by base64 of 24 to 64 random
 * bytes. The client supplies it, so the receiver can verify our deliveries
 * without us ever generating or sharing a key.
 */
export function checkWebhookSecret(raw: string): { ok: true; bytes: Uint8Array } | { ok: false; reason: string } {
  if (!raw.startsWith("whsec_")) return { ok: false, reason: "secret_prefix" };
  let bytes: Uint8Array;
  try {
    const binary = atob(raw.slice("whsec_".length));
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  } catch {
    return { ok: false, reason: "secret_base64" };
  }
  if (bytes.length < 24 || bytes.length > 64) return { ok: false, reason: "secret_length" };
  return { ok: true, bytes };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `v1,<base64 HMAC-SHA256(secret, "id.timestamp.body")>`, the Standard Webhooks value. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const checked = checkWebhookSecret(secret);
  if (!checked.ok) throw new Error(`Invalid webhook secret: ${checked.reason}`);
  const keyBytes = Uint8Array.from(checked.bytes);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`)
  );
  return `v1,${bytesToBase64(new Uint8Array(signature))}`;
}

const WEBHOOK_TIMEOUT_MS = 5000;

/**
 * POST one occurrence to a webhook target. Returns ok only for a 2xx answer;
 * the caller decides whether to retry. No redirects are followed, and the
 * secret, URL path and body are never logged.
 */
export async function deliverWebhook(
  target: WebhookTarget,
  occurrence: EventOccurrence
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const checked = checkWebhookUrl(target.url);
  if (!checked.ok) return { ok: false, error: checked.reason };

  const body = JSON.stringify(occurrence);
  const id = `msg_${crypto.randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signWebhook(target.secret, id, timestamp, body);

  try {
    const response = await fetch(checked.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
        "X-MCP-Subscription-Id": target.subscriptionId
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, error: "network" };
  }
}
