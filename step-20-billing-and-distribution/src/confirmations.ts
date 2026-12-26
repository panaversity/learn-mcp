import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
  type ServerContext
} from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { ToolTenantContext } from "./tenant";

/**
 * Confirmations for destructive tools.
 *
 * A destructive tool must never act on the first call. It answers with a
 * form-mode elicitation that says exactly what will happen and asks the user
 * to type a word or identifier. The context the answer belongs to travels as
 * `requestState`, which the client holds and echoes back, so it is
 * attacker-controlled on re-entry and must be sealed.
 *
 * `createRequestStateCodec` seals it with HMAC-SHA256: a payload plus an
 * expiry, under a key from the Worker secret `CONFIRMATION_SECRET`. Its
 * `bind` callback adds a second HMAC tag over a value we choose. This file
 * binds the company, the user and the MCP method - so a state minted for one
 * person or company cannot be replayed by another - and puts the tool name
 * and a digest of the tool arguments inside the sealed payload, where the
 * tool compares them before acting.
 *
 * The codec is signed, not encrypted: a client can decode and read the
 * payload. Never put a secret in it.
 */

export const CONFIRMATION_TTL_SECONDS = 300;

/** What travels inside the sealed state. Read by the tool, never trusted raw. */
export type ConfirmationPayload = {
  tool: string;
  /** SHA-256 of the canonical JSON arguments (the confirmation token is excluded). */
  args: string;
  /** Human-readable description of the action, so the summary cannot drift from the payload. */
  action: string;
};

export type ConfirmationCodec = {
  mint(payload: ConfirmationPayload, ctx?: ServerContext): Promise<string>;
  verify(state: string, ctx: ServerContext): Promise<ConfirmationPayload>;
};

/**
 * The exact value the codec binds: company, user and method, separated by NUL
 * so no part can be confused with another. It is stored as a domain-separated
 * HMAC tag, never in clear on the wire.
 */
export function confirmationBinding(
  tenant: Pick<ToolTenantContext, "orgId" | "userId">,
  method: string
): string {
  return `${tenant.orgId}\0${tenant.userId}\0${method}`;
}

/** One codec per request: the HMAC key plus this caller's binding. */
export function createConfirmations(
  tenant: Pick<ToolTenantContext, "orgId" | "userId">
): ConfirmationCodec {
  const key = env.CONFIRMATION_SECRET;
  if (!key || key.length < 32) {
    throw new Error("CONFIRMATION_SECRET must be set to at least 32 characters.");
  }
  return createRequestStateCodec<ConfirmationPayload>({
    key,
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    bind: (ctx) => confirmationBinding(tenant, ctx.mcpReq.method)
  });
}

/** Stable JSON (object keys sorted) so the same arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

/** SHA-256 hex digest, used to bind a confirmation to exact tool arguments. */
export async function hashArguments(args: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(args));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type ConfirmationOutcome =
  | { proceed: true }
  | { proceed: false; result: CallToolResult | InputRequiredResult };

const CONFIRM_SCHEMA = z.object({
  confirm: z.string().max(320).describe("The exact word or identifier shown in the message.")
});

function refused(message: string): ConfirmationOutcome {
  return { proceed: false, result: { content: [{ type: "text", text: message }], isError: true } };
}

/**
 * Gate one destructive tool call.
 *
 * - First call: asks for confirmation (elicitation when the client supports
 *   it, otherwise a summary plus a sealed token the next call must send back).
 * - Retry: the state must be present, sealed for this company/user/tool/args
 *   and unexpired, and the typed answer must match exactly.
 */
export async function confirmDestructiveAction(options: {
  ctx: ServerContext;
  codec: ConfirmationCodec;
  supportsElicitation: boolean;
  tool: string;
  action: string;
  expected: string;
  args: unknown;
  token?: string;
  closing?: string;
}): Promise<ConfirmationOutcome> {
  const { ctx, codec, tool, action, expected } = options;
  const argsHash = await hashArguments(options.args);
  const matches = (payload: ConfirmationPayload | undefined): boolean =>
    payload !== undefined && payload.tool === tool && payload.args === argsHash;

  // Fallback for clients without elicitation: the token from the previous call.
  if (options.token) {
    let payload: ConfirmationPayload;
    try {
      payload = await codec.verify(options.token, ctx);
    } catch {
      return refused("The confirmation token is invalid or has expired. Call the tool again to start a new confirmation.");
    }
    if (!matches(payload)) {
      return refused("The confirmation token was issued for a different tool or arguments. Call the tool again with the original arguments.");
    }
    return { proceed: true };
  }

  // Elicitation path: the SDK verified requestState before this handler ran.
  const state = ctx.mcpReq.requestState<ConfirmationPayload>();
  const hasResponses = ctx.mcpReq.inputResponses !== undefined;
  if (state !== undefined || hasResponses) {
    if (state === undefined) {
      return refused("This confirmation is missing its requestState. Call the tool again to start a new confirmation.");
    }
    if (!matches(state)) {
      return refused("This confirmation was issued for a different tool or arguments. Call the tool again.");
    }
    const content = acceptedContent(ctx.mcpReq.inputResponses, "confirm", CONFIRM_SCHEMA);
    if (content?.confirm !== expected) {
      return refused(`Nothing was changed: the confirmation did not match. Type exactly "${expected}" to confirm.`);
    }
    return { proceed: true };
  }

  const minted = await codec.mint({ tool, args: argsHash, action }, ctx);
  if (!options.supportsElicitation) {
    return {
      proceed: false,
      result: {
        // Nothing was changed yet, and a successful result would have to match
        // the tool's output schema, so this is an error result carrying the
        // next step: the summary and the sealed token to send back.
        isError: true,
        content: [{
          type: "text",
          text: `Confirmation required: ${action}\nNothing was changed. To confirm, call ${tool} again with the same arguments and confirmationToken:\n${minted}\nThe token expires in ${Math.round(CONFIRMATION_TTL_SECONDS / 60)} minutes and works only for this company, user, tool and arguments.`
        }]
      }
    };
  }
  return {
    proceed: false,
    result: inputRequired({
      requestState: minted,
      inputRequests: {
        confirm: inputRequired.elicit({
          message: `${action} ${options.closing ?? "This cannot be undone."} Type "${expected}" to confirm.`,
          requestedSchema: CONFIRM_SCHEMA
        })
      }
    })
  };
}
