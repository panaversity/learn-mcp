import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Under the 2026-07-28 spec there is no handshake: every request carries the
// protocol version and client capabilities in params._meta, and repeats the
// method (and tool name) in headers so gateways can route without parsing JSON.
const PROTOCOL_VERSION = "2026-07-28";

export type ToolResponse = {
  id: number;
  result?: {
    structuredContent?: Record<string, unknown>;
    content?: { type: string; text?: string }[];
    isError?: boolean;
  };
  error?: unknown;
};

/** Reads a JSON-RPC response sent either as plain JSON or as one SSE event. */
async function readResponse(response: Response): Promise<ToolResponse> {
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .join("");
    return JSON.parse(data) as ToolResponse;
  }
  return JSON.parse(text) as ToolResponse;
}

let nextId = 1000;

/** Sends one JSON-RPC request to /mcp as the user who owns `token`, and returns the raw HTTP response. */
export async function postMcp(token: string, method: string, params: Record<string, unknown> = {}, name?: string): Promise<Response> {
  return exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
          ...params,
        },
      }),
    }),
  );
}

/** Reads a JSON-RPC body (plain JSON or one SSE event). Exported for tests that check status codes themselves. */
export const readBody = readResponse;

/** Calls one tool on /mcp as the user who owns `token`, exactly as a client would. */
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResponse> {
  const response = await postMcp(token, "tools/call", { name, arguments: args }, name);
  expect(response.status).toBe(200);
  const body = await readResponse(response);
  expect(body.error).toBeUndefined();
  return body;
}

/**
 * Step 16: what the user types to confirm each destructive tool
 * (src/security/confirmations.ts), worked out from the call's arguments.
 */
const CONFIRM_WITH: Record<string, (args: Record<string, unknown>) => string> = {
  remove_member: (args) => String(args.email),
  clear_draft: () => "DISCARD",
  add_policy_document: (args) => String(args.document_id),
  bulk_import_orders: () => "IMPORT",
};

/** The confirmation_token in a "Confirmation needed" answer, or null if the answer isn't one. */
export function confirmationTokenIn(res: ToolResponse): string | null {
  const text = res.result?.content?.[0]?.text ?? "";
  if (!res.result?.isError || !text.startsWith("Confirmation needed")) return null;
  return /confirmation_token: (\S+)/.exec(text)?.[1] ?? null;
}

/**
 * Calls a destructive tool and, if it asks, confirms it the two-call way, as
 * a client without elicitation does (these test requests declare no
 * elicitation capability): the same arguments again, plus the token and what
 * the user typed. Returns the second answer, or the first if it didn't ask.
 */
export async function callConfirmed(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResponse> {
  const first = await callTool(token, name, args);
  const confirmationToken = confirmationTokenIn(first);
  if (!confirmationToken) return first;
  return callTool(token, name, { ...args, confirmation_token: confirmationToken, confirm_text: CONFIRM_WITH[name]!(args) });
}
