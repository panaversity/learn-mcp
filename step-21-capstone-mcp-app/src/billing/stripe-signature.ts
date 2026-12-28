// Step 20: Stripe webhook signature verification. NO Stripe SDK; WebCrypto HMAC-SHA256.
// Scheme (https://docs.stripe.com/webhooks#verify-manually):
//   header `Stripe-Signature: t=<unixSeconds>,v1=<hexHmac>[,v1=...]`
//   signed_payload = `${t}.${rawBody}`   (RAW request body, NOT re-serialized JSON)
//   expected = hex(HMAC-SHA256(webhookSecret, signed_payload))
//   verify at least one v1 in CONSTANT TIME; reject stale timestamps (tolerance; replay protection).
// Fails CLOSED: missing/malformed header, bad t, no v1, no match, too old -> false. Secret never logged.
import { timingSafeEqual } from "../events/webhook.js";

export const STRIPE_SIGNATURE_HEADER = "stripe-signature";
export const DEFAULT_TOLERANCE_SEC = 300;   // Stripe default 5 minutes

interface ParsedSigHeader { timestamp: number; v1: string[]; }

export function parseStripeSignatureHeader(header: string | null): ParsedSigHeader | null {
  if (!header) return null;
  let timestamp: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") { const t = Number(value); if (Number.isFinite(t)) timestamp = Math.floor(t); }
    else if (key === "v1" && value) v1.push(value.toLowerCase());
  }
  if (timestamp === null || v1.length === 0) return null;
  return { timestamp, v1 };
}

async function hmacSha256Hex(keyBytes: Uint8Array, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", keyBytes as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  let hex = ""; for (const b of sig) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Verify a Stripe webhook signature. `rawBody` = exact received bytes as string; `header` = Stripe-Signature.
 * `secret` = Stripe webhook signing secret (`whsec_...`; Wrangler secret; never committed/logged).
 * `toleranceSec` rejects events older/newer than tolerance. `nowSec` injectable for tests.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  toleranceSec: number = DEFAULT_TOLERANCE_SEC,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!secret) return false; // not configured -> fail closed
  const parsed = parseStripeSignatureHeader(header);
  if (!parsed) return false;
  if (Math.abs(nowSec - parsed.timestamp) > toleranceSec) return false; // stale/future -> reject
  const keyBytes = new TextEncoder().encode(secret);
  const expected = await hmacSha256Hex(keyBytes, `${parsed.timestamp}.${rawBody}`);
  for (const v1 of parsed.v1) {
    if (timingSafeEqual(expected, v1)) return true; // constant-time; length check inside
  }
  return false;
}

/** Build a valid `Stripe-Signature` header value (used by tests + local `stripe` CLI parity; NOT for production). */
export async function signStripePayloadForTest(rawBody: string, secret: string, timestampSec: number): Promise<string> {
  const sig = await hmacSha256Hex(new TextEncoder().encode(secret), `${timestampSec}.${rawBody}`);
  return `t=${timestampSec},v1=${sig}`;
}
