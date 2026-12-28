import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

async function greet(id: number, name: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real client sends Host; a request built in a test has none, and the handler rejects that.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  // The reply is either plain JSON or a server-sent event with a "data:" line.
  const json = body.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? body;
  return JSON.parse(json);
}

it("answers 20 concurrent greet calls, each with its own name", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `Person-${i}`);
  // map() starts every request before any of them is awaited.
  const replies = await Promise.all(names.map((name, i) => greet(i + 1, name)));

  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i + 1);
    expect(reply.result.structuredContent).toEqual({ greeting: `Hello, ${names[i]}! Nice to meet you.` });
  });
}, 30_000); // The first run can be slow, so allow more than Vitest's 5-second default.
