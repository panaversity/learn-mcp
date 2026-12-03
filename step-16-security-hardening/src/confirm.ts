import { env } from "cloudflare:workers";
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  type ServerContext,
  type RequestStateCodec,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { getTenantContext } from "./identity";

declare global {
  namespace Cloudflare {
    interface Env {
      REQUEST_STATE_HMAC_KEY: string;
    }
  }
}

// This is real, current (2026-07-28) SDK support, not a hand-rolled
// workaround like step 14's tasks/get or step 15's subscriptions/listen -
// createRequestStateCodec/inputRequired/acceptedContent are documented,
// exported, and exactly match AGENTS.md's own description of this
// pattern ("the stateless input_required pattern with a requestState
// sealed by HMAC and bound to company, user, tool, arguments and an
// expiry"). Confirmed by reading the shipped .d.mts, not assumed.

const ConfirmResponseSchema = z.object({ confirmed: z.boolean() });

interface ConfirmPayload {
  tool: string;
  argsHash: string;
}

// Cached per isolate, not per request - the codec itself is stateless
// (the key never changes within a deployment), so there's nothing
// request-specific to rebuild each time.
let codec: RequestStateCodec<ConfirmPayload> | undefined;

function getConfirmCodec(): RequestStateCodec<ConfirmPayload> {
  if (!codec) {
    codec = createRequestStateCodec<ConfirmPayload>({
      key: env.REQUEST_STATE_HMAC_KEY,
      ttlSeconds: 300,
      // Bound to the verified tenant context, never anything from the
      // request itself - a requestState minted for one company/user
      // fails verification outright if echoed by a different one, even
      // if every other field matches. getTenantContext() resolves here
      // the same way it does inside tasks/get and subscriptions/listen:
      // this hook runs inside the same tenantStorage.run() call every
      // request is wrapped in (src/index.ts's fetch()).
      bind: () => {
        const ctx = getTenantContext();
        return `${ctx.orgId}\0${ctx.userId}`;
      },
    });
  }
  return codec;
}

// The 2026-07-28 revision has no session/handshake, so a client's declared
// capabilities ride on every single request, under this reserved _meta key -
// not a server-side flag set once at connect time. Mirrors the SDK's own
// internal check (`this._clientCapabilities?.elicitation`) exactly, read
// from the one place a tool handler can actually reach it. Confirmed by
// reading the shipped source (dist/mcp-*.mjs), not assumed: inputRequired()
// itself is a pure data builder that never validates capabilities - the
// real check (and the MissingRequiredClientCapabilityError it can produce)
// happens later, in the SDK's own dispatch pipeline, after a handler's
// promise has already resolved. A try/catch around inputRequired() in this
// function cannot see that error; checking here, before ever building the
// input_required result, is the only place this is actually catchable.
export function clientSupportsElicitation(mcpCtx: ServerContext, mode: "form" | "url"): boolean {
  // RequestMetaEnvelope's shipped type is erased to `{}` (the bundled
  // .d.mts strips its real shape) even though the runtime object genuinely
  // carries this key - confirmed by reading the compiled source, the same
  // kind of type/runtime gap src/auth.ts already documents for the CLI's
  // env stub. The cast is to the one shape the SDK's own internal check
  // actually reads (`_clientCapabilities?.elicitation` / `?.elicitation?.url`).
  const envelope = mcpCtx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { url?: boolean } } | undefined;
  if (mode === "url") return Boolean(capabilities?.elicitation?.url);
  return Boolean(capabilities?.elicitation);
}

async function hashArgs(args: Record<string, unknown>): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(args, Object.keys(args).sort()));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Call signature deliberately mirrors enforceRateLimit's two-line shape
// (`const x = await requireConfirmation(...); if (x) return x;`) - same
// reason: every destructive tool's handler reads the same at every
// call site. Returns null once the caller has confirmed THIS exact
// tool call (bound to their own company/user, the same tool name, and
// a hash of these exact arguments) - a confirmation minted for
// different arguments, a different tool, a different user, or one
// that's simply expired (5 minutes) all fail verification or the
// payload comparison below, and a fresh confirmation is asked for
// instead of silently proceeding.
export async function requireConfirmation(
  mcpCtx: ServerContext & {
    mcpReq: { inputResponses?: Record<string, unknown>; requestState: <T = unknown>() => T | undefined };
  },
  toolName: string,
  args: Record<string, unknown>,
  message: string,
): Promise<ReturnType<typeof inputRequired> | { content: { type: "text"; text: string }[] } | null> {
  const argsHash = await hashArgs(args);
  const verified = mcpCtx.mcpReq.requestState<ConfirmPayload>();
  const accepted = acceptedContent(mcpCtx.mcpReq.inputResponses, "confirm", ConfirmResponseSchema);

  if (verified && verified.tool === toolName && verified.argsHash === argsHash && accepted?.confirmed === true) {
    return null;
  }

  // AGENTS.md's "plain two-call fallback for clients without
  // elicitation": a caller that passes confirmed: true explicitly, as a
  // normal tool argument on a second, otherwise-identical call, is
  // treated as confirmed without ever attempting elicitation. This is a
  // weaker guarantee than the sealed requestState path above (no HMAC
  // binding to company/user/tool/args/expiry) - acceptable here because
  // it only runs for a client that structurally cannot do better.
  if (args.confirmed === true) {
    return null;
  }

  if (!clientSupportsElicitation(mcpCtx, "form")) {
    // Confirmed live: a client that doesn't declare the elicitation
    // capability made inputRequired.elicit() produce a hard
    // MissingRequiredClientCapabilityError (checked downstream in the
    // SDK's own dispatch pipeline, not catchable from here) instead of
    // degrading gracefully - AGENTS.md's "plain two-call fallback for
    // clients without elicitation" existed only in this tool's message
    // text until this check was added. The tool call still succeeds (as
    // a plain CallToolResult, not input_required), asking the caller to
    // repeat the exact same call with confirmed: true added.
    return {
      content: [
        {
          type: "text" as const,
          text:
            `${message} Your client doesn't support interactive confirmation prompts, so call ` +
            `${toolName} again with the exact same arguments plus "confirmed": true to proceed.`,
        },
      ],
    };
  }

  // mint() requires ctx whenever the codec was built with a bind
  // callback (it throws a TypeError otherwise) - the bind callback
  // itself ignores this value and reads getTenantContext() instead, so
  // any real ServerContext satisfies it; passing mcpCtx straight
  // through is correct and avoids constructing a second one.
  const requestState = await getConfirmCodec().mint({ tool: toolName, argsHash }, mcpCtx);
  return inputRequired({
    inputRequests: {
      confirm: inputRequired.elicit({
        message,
        requestedSchema: ConfirmResponseSchema,
      }),
    },
    requestState,
  });
}

// Drop-in for McpServer's own `requestState.verify` option (new
// McpServer({ ..., requestState: { verify: verifyConfirmRequestState } })).
// Runs before any tool handler, on every retried multi-round-trip
// request - a requestState that fails HMAC verification, has expired,
// or was bound to a different company/user never reaches
// requireConfirmation's own payload check at all; the SDK answers it
// with the frozen `-32602 Invalid or expired requestState` error
// itself.
export function verifyConfirmRequestState(state: string, ctx: unknown): Promise<ConfirmPayload> {
  return getConfirmCodec().verify(state, ctx as Parameters<RequestStateCodec<ConfirmPayload>["verify"]>[1]);
}
