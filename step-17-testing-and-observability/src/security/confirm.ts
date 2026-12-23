import { createRequestStateCodec } from "@modelcontextprotocol/server";
import type { RequestStateCodec, ServerContext } from "@modelcontextprotocol/server";
import { actorBindingKey, actorFromContext, type Actor } from "./actor.js";

// Step 16: CONFIRMATION for destructive / irreversible actions.
//
// Every destructive tool requires explicit user approval before it runs, using
// the stateless `input_required` pattern (MCP multi-round-trip requests):
//   round 1 -> server returns input_required (form-mode elicitation) AND a
//              SEALED, single-use, expiring `requestState` token it minted;
//   round 2 -> client sends back the answers + that exact `requestState`.
//
// The token is signed + sealed with HMAC-SHA256 by MCP SDK v2's
// `createRequestStateCodec`, bound to COMPANY + USER, and it carries
// { tool, orgId, userId, argsHash, nonce, expiresAt }. We re-check EVERY field
// inside the handler; the codec only binds what we hand its `bind` callback.
// A retry with missing, changed, expired, replayed or cross-company state is
// refused. Plain two-call fallback (no elicitation client): round 1 returns a
// summary + sealed token as a normal result; round 2 sends it back as an
// argument. Never ask users to type passwords, tokens or payment details.

export const CONFIRMATION_TTL_SECONDS = 300; // short: 5 minutes.
export const CONFIRMATION_SECRET_MIN_BYTES = 32;

export interface ConfirmationPayload {
  v: 1;
  /** Tool this confirmation is for; a token minted for one tool can't confirm another. */
  tool: string;
  orgId: string;
  userId: string;
  /** SHA-256 of the canonical consequential arguments; any change invalidates. */
  argsHash: string;
  /** Single-use nonce; replay is refused via the nonce store. */
  nonce: string;
  /** Epoch seconds; independent of the codec's own `exp` (belt and suspenders). */
  expiresAt: number;
}

export class ConfirmationError extends Error {
  constructor(
    message: string,
    readonly reason: "missing" | "malformed" | "mac" | "expired" | "bind" | "tool" | "args" | "actor" | "phrase" | "replay",
  ) {
    super(message);
    this.name = "ConfirmationError";
  }
}

// --- canonical arguments + hashing -----------------------------------------

/** Deterministic JSON: object keys sorted recursively. Arrays keep order. */
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) out[key] = sortValue(obj[key]);
    return out;
  }
  return value;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function argsHashOf(args: unknown): Promise<string> {
  return sha256Hex(canonicalize(args ?? null));
}

// --- codec ------------------------------------------------------------------

/**
 * Build the confirmation codec. `key` is a Wrangler secret (CONFIRMATION_SECRET),
 * at least 32 bytes; fail closed if it's missing/too short.
 */
export function createConfirmationCodec(key: string, ttlSeconds = CONFIRMATION_TTL_SECONDS): RequestStateCodec<ConfirmationPayload> {
  if (typeof key !== "string" || key.length === 0) throw new ConfirmationError("CONFIRMATION_SECRET is not configured.", "mac");
  const bytes = new TextEncoder().encode(key);
  if (bytes.byteLength < CONFIRMATION_SECRET_MIN_BYTES) {
    throw new ConfirmationError(`CONFIRMATION_SECRET must be at least ${CONFIRMATION_SECRET_MIN_BYTES} bytes.`, "mac");
  }
  return createRequestStateCodec<ConfirmationPayload>({
    key: bytes,
    ttlSeconds,
    // Bind to the authenticated company + user. `verify` rejects state echoed
    // under a different actor. Tool + args are bound by OUR payload (checked
    // below); the codec can only bind what we give it here. Reads BOTH the
    // reference `extra.orgId/userId` shape and this server's `extra.caller`.
    bind: (ctx) => actorBindingKey(actorFromContext(ctx)),
  });
}

// --- mint + verify ----------------------------------------------------------

export async function mintConfirmation(
  codec: RequestStateCodec<ConfirmationPayload>,
  ctx: ServerContext,
  actor: Actor,
  tool: string,
  argsForBinding: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const argsHash = await argsHashOf(argsForBinding);
  const payload: ConfirmationPayload = {
    v: 1,
    tool,
    orgId: actor.orgId,
    userId: actor.userId,
    argsHash,
    nonce: crypto.randomUUID(),
    expiresAt: nowSeconds + CONFIRMATION_TTL_SECONDS,
  };
  return codec.mint(payload, ctx);
}

export interface VerifyConfirmationInput {
  codec: RequestStateCodec<ConfirmationPayload>;
  ctx: ServerContext;
  actor: Actor;
  tool: string;
  /** The exact consequential arguments from THIS retry; must match what round 1 saw. */
  argsForBinding: unknown;
  /** Sealed token: raw `requestState`/`confirmation`, or an already-verified payload (SDK hook resolved). */
  state: string | ConfirmationPayload | undefined;
  /** Typed phrase the user entered; must equal `requiredPhrase`. */
  phrase: string | undefined;
  /** Server-computed phrase to type, e.g. `delete <note_id>`. */
  requiredPhrase: string;
  /** Single-use nonce store (KV). When provided, replay is refused. */
  nonceStore?: { get(key: string): Promise<string | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> } | null;
  nowSeconds?: number;
}

export function isConfirmationPayload(value: unknown): value is ConfirmationPayload {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 && typeof v.tool === "string" && typeof v.orgId === "string" && typeof v.userId === "string" && typeof v.argsHash === "string" && typeof v.nonce === "string" && typeof v.expiresAt === "number";
}

/** Verify a confirmation retry, fail-closed. Returns the verified payload or throws ConfirmationError. */
export async function verifyConfirmation(input: VerifyConfirmationInput): Promise<ConfirmationPayload> {
  const { codec, ctx, actor, tool, argsForBinding, state, phrase, requiredPhrase, nonceStore } = input;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (state === undefined || (typeof state === "string" && state.trim() === "")) throw new ConfirmationError("Confirmation token is missing.", "missing");

  let payload: ConfirmationPayload;
  if (typeof state === "string") {
    try {
      payload = await codec.verify(state, ctx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "invalid";
      // Map SDK opaque reasons; never reveal payload. 'mac'|'expired'|'bind'|'malformed'.
      const reason = msg.includes("expired") ? "expired" : msg.includes("bind") ? "bind" : msg.includes("mac") ? "mac" : "malformed";
      throw new ConfirmationError(`Confirmation rejected (${reason}).`, reason);
    }
  } else if (isConfirmationPayload(state)) {
    // Already verified by the MCP server's requestState.verify hook. We still
    // re-check tool / actor / args / expiry / phrase / replay below.
    payload = state;
  } else {
    throw new ConfirmationError("Confirmation is malformed.", "malformed");
  }

  if (payload.v !== 1) throw new ConfirmationError("Confirmation version mismatch.", "malformed");
  if (payload.tool !== tool) throw new ConfirmationError("Confirmation is for a different tool.", "tool");
  // Company + user must match the CURRENT authenticated actor. Cross-company retry refused.
  if (payload.orgId !== actor.orgId || payload.userId !== actor.userId) throw new ConfirmationError("Confirmation actor mismatch.", "actor");
  if (payload.expiresAt <= now) throw new ConfirmationError("Confirmation expired.", "expired");
  const expectedArgsHash = await argsHashOf(argsForBinding);
  if (payload.argsHash !== expectedArgsHash) throw new ConfirmationError("Arguments changed since confirmation.", "args");

  // Typed phrase must match exactly (defends against accidental or injected confirmation).
  if (phrase === undefined || phrase.trim() !== requiredPhrase) throw new ConfirmationError("Typed confirmation phrase does not match.", "phrase");

  // Single-use: refuse replay of an already-used nonce. (KV check-and-delete is
  // best-effort under eventual consistency; never rely on it alone.)
  if (nonceStore) {
    const key = `confirm-used:${payload.nonce}`;
    if ((await nonceStore.get(key)) !== null) throw new ConfirmationError("Confirmation was already used.", "replay");
    await nonceStore.put(key, "1", { expirationTtl: CONFIRMATION_TTL_SECONDS });
  }

  return payload;
}
