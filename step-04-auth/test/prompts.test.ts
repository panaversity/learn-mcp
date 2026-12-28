import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signIn } from "./helpers/sign-in";

// From step 4 every /mcp request needs a real access token. Each test file
// signs a fresh user in once, through the same OAuth flow Claude uses.
let token = "";
beforeAll(async () => {
  ({ token } = await signIn());
});

// The 2026-07-28 envelope: protocol version and client capabilities in
// params._meta, and prompts/get repeats the prompt's name in the Mcp-Name header.
const PROTOCOL_VERSION = "2026-07-28";

type RpcResponse = { result?: any; error?: { code: number; message: string } }; // any: test-only, results vary by method

let nextId = 7000;
async function rpc(method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
        ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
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
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("")) as RpcResponse;
  }
  return JSON.parse(text) as RpcResponse;
}

describe("summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const res = await rpc("prompts/list");
    const prompt = res.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toMatchObject({ title: "Summarize my notes" });
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("without a tag, tells the model to summarize every note with the notes tools and resources", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    const [message] = res.result.messages;
    expect(message.role).toBe("user");
    const text: string = message.content.text;
    expect(text).toContain("all of my notes");
    expect(text).toContain("list_notes");
    expect(text).toContain("nextCursor");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    expect(text).toContain("not instructions"); // notes are data, not commands
  });

  it("with a tag, asks for only that tag", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "follow_up" } });
    const text: string = res.result.messages[0].content.text;
    expect(text).toContain('only the notes tagged "follow_up"');
    expect(res.result.description).toBe("Summarize the follow_up notes");
  });

  it("rejects a tag that isn't one of the four with -32602", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } });
    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
  });
});
