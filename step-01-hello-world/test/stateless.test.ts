import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * Every request carries its own protocol version and client capabilities, so
 * there is no handshake and no session. These tests send real HTTP requests to
 * /mcp and check that each one is answered on its own.
 */
const PROTOCOL_VERSION = "2026-07-28";

type CallResult = {
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  isError?: boolean;
};

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number = 1,
): Promise<CallResult> {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        // The headers must agree with the body (2026-07-28 spec).
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );

  expect(response.status).toBe(200);
  const body = (await response.json()) as { result?: CallResult };
  expect(body.result).toBeDefined();
  return body.result as CallResult;
}

describe("greet", () => {
  it("answers 20 concurrent calls with each caller's own name", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Buyer ${index + 1}`);

    // All 20 requests are in flight at the same time. If the server kept
    // anything between requests, one answer would leak into another.
    const results = await Promise.all(
      names.map((name, index) => callTool("greet", { name }, index + 1)),
    );

    results.forEach((result, index) => {
      expect(result.structuredContent?.name).toBe(names[index]);
      expect(result.content?.[0]?.text).toContain(names[index]);
    });
  });

  it("rejects an empty name with a recoverable error", async () => {
    const result = await callTool("greet", { name: "" });
    expect(result.isError).toBe(true);
  });
});

describe("get_time", () => {
  it("uses the requested time zone", async () => {
    const result = await callTool("get_time", { timezone: "Asia/Karachi" });
    expect(result.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(String(result.content?.[0]?.text)).toContain("Asia/Karachi");
  });

  it("falls back to UTC when no time zone is given", async () => {
    const result = await callTool("get_time", {});
    expect(result.structuredContent?.timezone).toBe("UTC");
  });

  it("explains an unknown time zone instead of throwing", async () => {
    const result = await callTool("get_time", { timezone: "Mars/Olympus" });
    expect(result.isError).toBe(true);
  });
});
