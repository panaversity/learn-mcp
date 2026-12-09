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

/** Calls one tool on /mcp as the user who owns `token`, exactly as a client would. */
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResponse> {
  const id = nextId++;
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
          name,
          arguments: args,
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  const body = await readResponse(response);
  expect(body.error).toBeUndefined();
  return body;
}
