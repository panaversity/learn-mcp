import { env, exports } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import { registerCreateNote } from "../src/tools/create-note";
import { registerDeleteNote } from "../src/tools/delete-note";
import { signIn } from "./helpers/sign-in";

// From step 4 every /mcp request needs a real access token. Each test file
// signs a fresh user in once, through the same OAuth flow Claude uses.
let token = "";
beforeAll(async () => {
  ({ token } = await signIn());
});

// Same 2026-07-28 envelope as stateless.test.ts: no handshake, so every request
// carries the protocol version and client capabilities in params._meta.
const PROTOCOL_VERSION = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
};

type RpcResponse = { id?: number; method?: string; result?: any; error?: { code: number; message: string; data?: any } }; // any: test-only, results vary by method

let nextId = 5000;
function rpcRequest(method: string, params: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Request {
  return new Request("http://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
      // tools/call and prompts/get repeat params.name here, and resources/read
      // repeats params.uri, so a gateway can route without parsing the body.
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
      ...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta: META, ...params } }),
  });
}

/** Reads a JSON-RPC response sent either as plain JSON or as one SSE event. */
async function rpc(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<RpcResponse> {
  const response = await exports.default.fetch(rpcRequest(method, params, headers));
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    return JSON.parse(data) as RpcResponse;
  }
  return JSON.parse(text) as RpcResponse;
}

async function createNote(title: string, body: string, tag = "meeting"): Promise<string> {
  const res = await rpc("tools/call", { name: "create_note", arguments: { title, body, tag } }, { "Mcp-Name": "create_note" });
  return res.result.structuredContent.id as string;
}

describe("notes as resources", () => {
  it("offers the note://{id} template", async () => {
    const res = await rpc("resources/templates/list");
    expect(res.result.resourceTemplates).toContainEqual(
      expect.objectContaining({ name: "note", uriTemplate: "note://{id}", mimeType: "text/markdown" }),
    );
  });

  it("lists a saved note and reads it back as Markdown", async () => {
    const id = await createNote("Lahore Traders: quarterly review", "Agreed a 5% volume discount.");

    const listed = await rpc("resources/list");
    expect(listed.result.resources).toContainEqual(
      expect.objectContaining({ uri: `note://${id}`, name: "Lahore Traders: quarterly review", mimeType: "text/markdown" }),
    );

    const read = await rpc("resources/read", { uri: `note://${id}` });
    const [content] = read.result.contents;
    expect(content.uri).toBe(`note://${id}`);
    expect(content.text).toContain("# Lahore Traders: quarterly review");
    expect(content.text).toContain("Tag: meeting");
    expect(content.text).toContain("Agreed a 5% volume discount.");
    // Notes change often and will belong to one user: never cache them in a shared cache.
    expect(read.result.cacheScope).toBe("private");
  });

  it("answers -32602 Resource not found for a missing or malformed note, never empty contents", async () => {
    for (const uri of ["note://11111111-1111-1111-1111-111111111111", "note://not-an-id", "note://..%2F..%2Fsecret"]) {
      const res = await rpc("resources/read", { uri });
      expect(res.result).toBeUndefined();
      expect(res.error?.code).toBe(-32602);
      expect(res.error?.data?.uri).toBe(uri);
    }
  });
});

describe("list-changed notifications", () => {
  // We test the wiring here: the tools must call the hook exactly when the list
  // of notes really changes. The delivery itself (handler.notify writing to an
  // open subscriptions/listen stream) can't be tested from inside vitest,
  // because the test runner refuses to let one request's code write to a stream
  // owned by another. Check delivery by hand: open a listen stream against
  // `npm run dev` (curl or the MCP Inspector), then save a note.
  type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: any }>; // any: test-only
  const owner = { orgId: "org1", userId: "user1" };
  function toolWithSpy(register: (server: McpServer, kv: KVNamespace, owner: { orgId: string; userId: string }, hook: () => void) => void) {
    let handler: Handler | undefined;
    const fakeServer = { registerTool: (_n: string, _c: unknown, h: Handler) => (handler = h) } as unknown as McpServer;
    const calls = { count: 0 };
    register(fakeServer, env.NOTES, owner, () => calls.count++);
    return { call: handler!, calls };
  }

  it("calls onNotesChanged when a note is created or deleted, and not when nothing changed", async () => {
    const create = toolWithSpy(registerCreateNote);
    const del = toolWithSpy(registerDeleteNote);

    const created = await create.call({ title: "Multan Mart: new order", body: "Wants 40 cartons next week.", tag: "call" });
    expect(create.calls.count).toBe(1);

    await del.call({ id: created.structuredContent.id });
    expect(del.calls.count).toBe(1);

    // Deleting a note that isn't there changes nothing, so it announces nothing.
    const missing = await del.call({ id: "11111111-1111-1111-1111-111111111111" });
    expect(missing.isError).toBe(true);
    expect(del.calls.count).toBe(1);
  });
});
