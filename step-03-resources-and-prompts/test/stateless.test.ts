import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Send one JSON-RPC request to /mcp and return the parsed JSON-RPC reply.
// The server answers as a server-sent event ("data: {...}"), so we read that line.
async function rpc(method: string, params: unknown, id = 1) {
  const res = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(dataLine ? dataLine.slice(5).trim() : text);
}

describe("step 02 server", () => {
  it("lists all six tools", async () => {
    const reply = await rpc("tools/list", {});
    const names = reply.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["create_note", "delete_note", "get_note", "get_time", "greet", "list_notes"]);
  });

  it("keeps no state between requests: 20 concurrent greet calls each get their own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const replies = await Promise.all(
      names.map((name, i) => rpc("tools/call", { name: "greet", arguments: { name } }, i + 1)),
    );
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.content[0].text).toContain(names[i]);
      // No other caller's name may appear in this reply.
      names.filter((n) => n !== names[i] && !names[i].startsWith(n + "0")).forEach((other) => {
        const exact = new RegExp(`\\b${other}\\b`);
        expect(exact.test(reply.result.content[0].text)).toBe(false);
      });
    });
  });

  it("get_time returns a time for a valid timezone", async () => {
    const reply = await rpc("tools/call", { name: "get_time", arguments: { timezone: "Asia/Karachi" } });
    expect(reply.result.structuredContent.timezone).toBe("Asia/Karachi");
    expect(reply.result.isError).toBeFalsy();
  });

  it("get_time gives a recoverable error for a bad timezone", async () => {
    const reply = await rpc("tools/call", { name: "get_time", arguments: { timezone: "Mars/Olympus" } });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Asia/Karachi");
  });
});

describe("non-MCP paths", () => {
  it("answers 404 on OAuth discovery paths, because this server has no sign-in yet", async () => {
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource", "/register"]) {
      const res = await exports.default.fetch(`https://example.com${path}`);
      expect(res.status).toBe(404);
    }
  });
});