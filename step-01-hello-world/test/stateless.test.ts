import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

// Under the 2026-07-28 spec there is no handshake: every request carries the
// protocol version and client capabilities in params._meta, and repeats the
// method (and tool name) in headers so gateways can route without parsing JSON.
const PROTOCOL_VERSION = "2026-07-28";

function greetRequest(id: number, name: string): Request {
  return new Request("http://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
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
        name: "greet",
        arguments: { name },
      },
    }),
  });
}

type GreetResponse = {
  id: number;
  result?: { structuredContent?: { greeting?: string }; isError?: boolean };
  error?: unknown;
};

/** Reads a JSON-RPC response sent either as plain JSON or as one SSE event. */
async function readResponse(response: Response): Promise<GreetResponse> {
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .join("");
    return JSON.parse(data) as GreetResponse;
  }
  return JSON.parse(text) as GreetResponse;
}

describe("stateless /mcp", () => {
  // The concurrent test below can't catch a shared server on its own, because
  // greet keeps no state. This check catches it directly: the factory must
  // build a new McpServer on every call.
  it("builds a new McpServer for every request", () => {
    expect(createServer()).not.toBe(createServer());
  });

  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker isolate.
    const responses = await Promise.all(
      names.map((name, i) => exports.default.fetch(greetRequest(i + 1, name))),
    );

    for (const [i, response] of responses.entries()) {
      expect(response.status).toBe(200);
      const body = await readResponse(response);
      // The JSON-RPC id ties each reply to its own request...
      expect(body.id).toBe(i + 1);
      expect(body.error).toBeUndefined();
      expect(body.result?.isError).toBeFalsy();
      // ...and the greeting must name that request's person, and nobody else.
      const greeting = body.result?.structuredContent?.greeting ?? "";
      expect(greeting).toContain(`Hello, ${names[i]}!`);
      for (const other of names) {
        if (other !== names[i]) expect(greeting).not.toContain(`${other}!`);
      }
    }
  });
});
