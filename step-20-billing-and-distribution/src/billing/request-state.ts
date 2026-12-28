// Step 20: sealed requestState. Reuses the STEP-16 helper: MCP SDK v2 `createRequestStateCodec`.
//   - HMAC-SHA256 signed (not encrypted); key = Wrangler secret `REQUEST_STATE_SECRET` (>= 32 bytes); never committed.
//   - short expiry (TTL); constant-time verify; fail-closed (throws `malformed|mac|expired|bind`, opaque reason).
//   - BOUND to company + user + tool + arguments: we seal `orgId,userId,tool,argsCanonical` in the payload AND
//     `bind` on org+user from the verified ServerContext; on retry we re-check every field. A retry from anyone
//     else, any other tool, or changed arguments is refused. (Step-16 wording: the codec only binds what our
//     `bind` function puts in; it protects INTEGRITY, not confidentiality — put no secrets in the payload.)
//   We verify MANUALLY (no `ServerOptions.requestState.verify` hook configured) so `ctx.mcpReq.requestState()`
//   returns the raw wire string; `verifyConfirmation` does codec.verify + explicit field re-checks.
import { createRequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { canonicalJson } from "../events/webhook.js";

export const REQUEST_STATE_TTL_SECONDS = 600; // 10 minutes; short.

/** What we seal (payload `p`). No secrets. */
export interface SealedPayload {
  kind: "costly_action_confirmation" | "upgrade";
  orgId: string;
  userId: string;
  tool: string;
  argsCanonical: string;      // canonical JSON of tool arguments at issue time; re-checked on retry
  /** snapshot shown to user at first call; informational. */
  usageSharePct?: number;
  currentUsed?: number;
  monthlyLimit?: number | null;
  plan?: string;
  targetPlan?: string;
  checkoutSessionId?: string;
}

export interface RequestStateCodecForBilling {
  mint(payload: SealedPayload, ctx?: ServerContext): Promise<string>;
  verify(state: string, ctx: ServerContext): Promise<SealedPayload>;
}

function orgUserBind(ctx: ServerContext): string {
  // caller may sit on http.authInfo (2026-07-28) or authInfo; read either; empty -> still symmetric.
  const c = ctx as unknown as { http?: { authInfo?: { extra?: { caller?: unknown } } }; authInfo?: { extra?: { caller?: unknown } } };
  const caller = (c.http?.authInfo?.extra?.caller ?? c.authInfo?.extra?.caller ?? {}) as { orgId?: string; userId?: string };
  const orgId = typeof caller.orgId === "string" ? caller.orgId : "";
  const userId = typeof caller.userId === "string" ? caller.userId : "";
  return canonicalJson({ orgId, userId });
}

/** Build a codec. `secret` = Wrangler secret `REQUEST_STATE_SECRET`. bind = verified org+user. */
export function createBillingRequestStateCodec(secret: string, ttlSeconds: number = REQUEST_STATE_TTL_SECONDS): RequestStateCodecForBilling {
  if (!secret || new TextEncoder().encode(secret).byteLength < 32) {
    throw new Error("REQUEST_STATE_SECRET must be set and at least 32 bytes (Wrangler secret).");
  }
  const codec = createRequestStateCodec<SealedPayload>({ key: secret, ttlSeconds, bind: (ctx) => orgUserBind(ctx) });
  return {
    mint: (payload, ctx) => codec.mint(payload, ctx),
    verify: (state, ctx) => codec.verify(state, ctx),
  };
}

export interface VerifyConfirmationInput {
  rawState: string | undefined;
  ctx: ServerContext;
  expect: { orgId: string; userId: string; tool: string; args: unknown; kind: SealedPayload["kind"] };
}

/**
 * Full verification: codec.verify (MAC + expiry + org/user bind) AND explicit re-check of kind, org, user,
 * tool, argsCanonical. Returns the sealed payload. THROWS a clear error on any mismatch (fail closed).
 */
export async function verifyConfirmation(codec: RequestStateCodecForBilling, input: VerifyConfirmationInput): Promise<SealedPayload> {
  if (!input.rawState || typeof input.rawState !== "string") throw new RequestStateError("REQUEST_STATE_MISSING");
  let p: SealedPayload;
  try { p = await codec.verify(input.rawState, input.ctx); }
  catch { throw new RequestStateError("REQUEST_STATE_INVALID"); } // opaque; no which-check leak
  const argsCanonical = canonicalJson(input.expect.args ?? {});
  if (
    p.kind !== input.expect.kind ||
    p.orgId !== input.expect.orgId ||
    p.userId !== input.expect.userId ||
    p.tool !== input.expect.tool ||
    p.argsCanonical !== argsCanonical
  ) throw new RequestStateError("REQUEST_STATE_BIND_MISMATCH");
  return p;
}

export class RequestStateError extends Error {
  constructor(public code: string) { super(code); this.name = "RequestStateError"; }
}

export function sealedArgs(args: unknown): string { return canonicalJson(args ?? {}); }
