import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

// MCP 2026-07-28 is stateless: no initialize handshake. Every request carries
// protocol version + client capabilities in _meta.
const META = {
  [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
  [CLIENT_CAPABILITIES_META_KEY]: {},
  [CLIENT_INFO_META_KEY]: { name: "step-01-test", version: "0.0.0" },
};

async function callGreet(id: number, name: string): Promise<{ name: string; greeting: string }> {
  const res = await SELF.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: META },
    }),
  });
  expect(res.status).toBe(200);
  const payload = await readMcpResponse(res);
  const structured = payload.result.structuredContent as { name: string; greeting: string };
  return structured;
}

async function callGetTime(id: number, args: { timezone?: string }): Promise<McpToolResult> {
  const res = await SELF.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "get_time",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "get_time", arguments: args, _meta: META },
    }),
  });
  expect(res.status).toBe(200);
  const payload = await readMcpResponse(res);
  return payload.result;
}

interface McpContent {
  type: string;
  text?: string;
}

interface McpToolResult {
  structuredContent?: unknown;
  isError?: boolean;
  content?: McpContent[];
}

// createMcpHandler may answer JSON or SSE; read either.
async function readMcpResponse(res: Response): Promise<{ result: McpToolResult }> {
  const ctype = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (ctype.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse((dataLine ?? "data:{}").slice(5).trim());
  }
  return JSON.parse(raw);
}

describe("greet tool", () => {
  it("keeps no state between requests: 20 concurrent calls each keep their own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `user-${i}`);
    const results = await Promise.all(names.map((n, i) => callGreet(i + 1, n)));
    results.forEach((r, i) => {
      expect(r.name).toBe(names[i]);
      expect(r.greeting).toContain(names[i]);
    });
    expect(new Set(results.map((r) => r.name)).size).toBe(20);
  });
});

describe("get_time tool", () => {
  it("returns structured output for valid IANA timezone Asia/Karachi", async () => {
    const result = await callGetTime(1001, { timezone: "Asia/Karachi" });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      iso: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      timezone: "Asia/Karachi",
      formatted: expect.stringMatching(/\S/),
    });
  });

  it("returns structured output for UTC timezone", async () => {
    const result = await callGetTime(1002, { timezone: "UTC" });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      iso: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      timezone: "UTC",
      formatted: expect.stringMatching(/\S/),
    });
  });

  it("returns recoverable tool error for invalid timezone without crashing Worker", async () => {
    const result = await callGetTime(1003, { timezone: "Not/A_Real_Timezone" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const errorText = result.content?.map((part) => part.text ?? "").join("\n") ?? "";
    expect(errorText).toContain("Unknown time zone");
    expect(errorText).toContain("Not/A_Real_Timezone");
  });
});
