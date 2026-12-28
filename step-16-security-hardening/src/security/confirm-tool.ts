import { acceptedContent, inputRequired } from "@modelcontextprotocol/server";
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Actor } from "./actor.js";
import { mintConfirmation, verifyConfirmation, ConfirmationError, type ConfirmationPayload, type VerifyConfirmationInput } from "./confirm.js";

// Step 16: reusable CONFIRMATION gate for destructive / irreversible tools.
//
// Stateless two-round-trip (MCP multi-round-trip requests):
//   round 1 (no confirmation yet): return input_required with FORM-MODE
//       elicitation asking the user to type an exact phrase, AND a sealed,
//       single-use, expiring `requestState`. NOTHING has happened yet.
//   round 2: the client sends back the answers + the EXACT `requestState`
//       (elicitation clients), or `confirmation` + `confirm` args (two-call
//       fallback for clients without elicitation). We re-verify EVERYTHING:
//       HMAC + expiry + company/user bind (codec) AND tool + args hash + expiry
//       + single-use nonce + typed phrase (our payload checks). A retry whose
//       state is missing, changed, expired, replayed or cross-company is refused.
//       Fail closed; on any refusal NOTHING happens.
// We never ask for passwords, tokens, payment details, or anything secret.

export const CONFIRM_KEY = "confirm";
export const CONFIRMATION_ARG = "confirmation";

/** Form-mode elicitation schema; the answer is re-validated with this same schema. */
export const ConfirmFormSchema = z
  .object({ [CONFIRM_KEY]: z.string().max(500).describe("Type the exact phrase shown to confirm. Nothing else is accepted.") })
  .strict();

/** Elicitation WIRE schema (must not contain `additionalProperties`; re-validate answer with `ConfirmFormSchema`). */
export const ConfirmElicitSchema = z.object({ [CONFIRM_KEY]: z.string().max(500).describe("Type the exact phrase shown to confirm. Nothing else is accepted.") });

/** Confirmation args added to every destructive tool's input schema. Strict schema still applies. */
export const ConfirmationInputFields = {
  [CONFIRMATION_ARG]: z.string().min(1).max(8192).optional().describe("Two-call fallback: sealed token from round 1, sent back unchanged."),
  [CONFIRM_KEY]: z.string().max(500).optional().describe("Typed confirmation phrase; must equal the phrase the server named."),
};

export interface RequireConfirmationInput {
  server: McpServer;
  ctx: ServerContext;
  codec: VerifyConfirmationInput["codec"];
  actor: Actor;
  tool: string;
  /** Exact consequential arguments bound into the confirmation. Confirmation fields themselves are NOT included. */
  bindingArgs: unknown;
  /** Server-computed phrase the user must type, e.g. `remove member <memberId>`. */
  requiredPhrase: string;
  /** Human-readable summary of exactly what will happen, shown in the elicitation. Untrusted data is escaped upstream. */
  message: string;
  /** Extra raw sealed token if not carried in `requestState` (two-call `confirmation` arg). */
  fallbackState?: string;
  /** Extra typed phrase if not in elicitation answers (two-call `confirm` arg). */
  fallbackPhrase?: string;
  nonceStore?: VerifyConfirmationInput["nonceStore"];
}

export type ConfirmationGate = { proceed: true; payload: ConfirmationPayload } | { proceed: false; result: InputRequiredResult | CallToolResult };

/**
 * Round-1 vs round-2 confirmation gate. Caller passes the tool's consequential args ONLY (no confirmation fields).
 * `proceed:false` result must be returned verbatim; nothing should have happened yet.
 */
export async function requireConfirmation(input: RequireConfirmationInput): Promise<ConfirmationGate> {
  const { server, ctx, codec, actor, tool, bindingArgs, requiredPhrase, message, nonceStore } = input;

  // Confirmation arrives via embedded elicitation + requestState (round 2), or plain `confirmation` + `confirm` args.
  const elicitationAnswers = acceptedContent(ctx.mcpReq.inputResponses, CONFIRM_KEY, ConfirmFormSchema);
  const stateFromElicitation = safeRequestState(ctx);
  const rawState = (stateFromElicitation ?? input.fallbackState) as string | ConfirmationPayload | undefined;
  const phrase = elicitationAnswers?.[CONFIRM_KEY] ?? input.fallbackPhrase;

  const hasConfirmationAttempt = rawState !== undefined || input.fallbackState !== undefined || phrase !== undefined;

  // ---- round 1: nothing confirmed yet -> ask. Nothing has happened. ----
  if (!hasConfirmationAttempt) {
    const token = await mintConfirmation(codec, ctx, actor, tool, bindingArgs);
    if (clientSupportsElicitation(server)) {
      return {
        proceed: false,
        result: inputRequired({
          inputRequests: { [CONFIRM_KEY]: inputRequired.elicit({ message, requestedSchema: ConfirmElicitSchema }) },
          requestState: token,
        }),
      };
    }
    // Plain two-call fallback for clients WITHOUT elicitation. NOTHING has happened. Call again with
    // `confirmation` = confirmation_token and `confirm` = required_phrase.
    return {
      proceed: false,
      result: {
        content: [
          {
            type: "text",
            // The token is written out in full: a client that reads only text content
            // (not structuredContent) must still be able to complete the retry.
            text:
              `${message}\n\nNothing has happened yet. Call ${tool} again with the SAME arguments, ${CONFIRMATION_ARG}=${token} and ${CONFIRM_KEY}="${requiredPhrase}".`,
          },
        ],
        structuredContent: {
          confirmation_required: true,
          confirmation_token: token,
          required_phrase: requiredPhrase,
          instructions: `Call ${tool} again with the SAME arguments, ${CONFIRMATION_ARG}=the confirmation_token value in this result, and ${CONFIRM_KEY}="${requiredPhrase}".`,
        },
        isError: true,
      },
    };
  }

  // ---- round 2: verify confirmation, fail-closed ----
  try {
    const payload = await verifyConfirmation({ codec, ctx, actor, tool, argsForBinding: bindingArgs, state: rawState, phrase, requiredPhrase, nonceStore });
    return { proceed: true, payload };
  } catch (err) {
    const reason = err instanceof ConfirmationError ? err.reason : "malformed";
    const message = err instanceof Error ? err.message : "Confirmation refused.";
    // Diagnostics: the reason is an enum (no payload, no secret) and makes refusals debuggable.
    console.error(`confirmation refused for ${tool}: ${reason}`);
    // Never reveal payload/secret; nothing has happened.
    return { proceed: false, result: { content: [{ type: "text", text: `CONFIRMATION_REFUSED: ${message}` }], isError: true, _meta: { confirmationReason: reason } } };
  }
}

function safeRequestState(ctx: ServerContext): unknown {
  try {
    return ctx.mcpReq.requestState<unknown>();
  } catch {
    return undefined;
  }
}

export function clientSupportsElicitation(server: McpServer): boolean {
  try {
    const caps = (server.server as unknown as { getClientCapabilities?: () => Record<string, unknown> | undefined }).getClientCapabilities?.();
    return caps !== undefined && caps.elicitation !== undefined;
  } catch {
    return false;
  }
}

// --- shared dependency bundle for tools ------------------------------------
export interface ConfirmationDeps {
  codec: import("@modelcontextprotocol/server").RequestStateCodec<ConfirmationPayload>;
  audit?: import("./audit.js").AuditSink | null;
  nonceStore?: VerifyConfirmationInput["nonceStore"];
  authDb?: unknown;
}
