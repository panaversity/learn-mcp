import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * The tests talk to the Worker's own /mcp endpoint, so resources, prompts and
 * the resource template go through the same path a client uses.
 *
 * The 2026-07-28 spec requires the standard headers on every request: the
 * protocol version, the method, and (for the methods that mirror a body field)
 * the name: tools/call mirrors params.name, prompts/get mirrors params.name and
 * resources/read mirrors params.uri.
 */
const PROTOCOL_VERSION = "2026-07-28";

type RpcResponse = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

async function rpc(
  method: string,
  params: Record<string, unknown>,
  options: { name?: string; id?: number } = {},
): Promise<RpcResponse> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (options.name !== undefined) headers["Mcp-Name"] = options.name;

  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: options.id ?? 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );

  expect(response.status).toBe(200);
  return (await response.json()) as RpcResponse;
}

async function createNote(title: string, body: string): Promise<{ id: string; title: string }> {
  const response = await rpc("tools/call", { name: "create_note", arguments: { title, body } }, {
    name: "create_note",
  });
  expect(response.error).toBeUndefined();
  const result = response.result as { structuredContent?: { note?: { id: string; title: string } } };
  const note = result.structuredContent?.note;
  expect(note?.id).toMatch(/^[0-9a-f-]{36}$/);
  return note as { id: string; title: string };
}

describe("notes as resources", () => {
  it("publishes the note://{id} template", async () => {
    const response = await rpc("resources/templates/list", {});
    expect(response.error).toBeUndefined();

    const templates = response.result?.resourceTemplates as { uriTemplate: string; name: string }[];
    expect(templates.map((template) => template.uriTemplate)).toContain("note://{id}");
  });

  it("lists each note as a resource with plain-text content", async () => {
    const created = await createNote("Karachi Foods wants a price list", "Ali wants it by Friday.");

    const response = await rpc("resources/list", {});
    expect(response.error).toBeUndefined();

    const resources = response.result?.resources as
      | { uri: string; name: string; mimeType?: string }[]
      | undefined;
    const resource = resources?.find((entry) => entry.uri === `note://${created.id}`);
    expect(resource).toBeDefined();
    expect(resource?.name).toBe("Karachi Foods wants a price list");
    expect(resource?.mimeType).toBe("text/plain");
  });

  it("reads one note through resources/read", async () => {
    const created = await createNote("Met Umer at Lahore Traders", "Umer asked for terms on 30 days.");

    const response = await rpc(
      "resources/read",
      { uri: `note://${created.id}` },
      { name: `note://${created.id}` },
    );
    expect(response.error).toBeUndefined();

    const contents = response.result?.contents as { uri: string; text?: string }[];
    expect(contents[0]?.uri).toBe(`note://${created.id}`);
    expect(contents[0]?.text).toContain("Met Umer at Lahore Traders");
    expect(contents[0]?.text).toContain("terms on 30 days");
  });

  it("answers an unknown note URI with a clear not-found error", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const response = await rpc("resources/read", { uri: `note://${missing}` }, {
      name: `note://${missing}`,
    });

    expect(response.error).toBeDefined();
    expect(response.error?.message).toContain("list_notes");
  });

  it("stops listing a note once it is deleted", async () => {
    const created = await createNote("Delete me", "This resource should disappear.");

    const deleted = await rpc(
      "tools/call",
      { name: "delete_note", arguments: { id: created.id } },
      { name: "delete_note" },
    );
    expect(deleted.error).toBeUndefined();

    const response = await rpc("resources/list", {});
    const resources = response.result?.resources as { uri: string }[] | undefined;
    expect(resources?.some((entry) => entry.uri === `note://${created.id}`)).toBe(false);
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const response = await rpc("prompts/list", {});
    expect(response.error).toBeUndefined();

    const prompts = response.result?.prompts as
      | { name: string; arguments?: { name: string; required?: boolean }[] }[]
      | undefined;
    const prompt = prompts?.find((entry) => entry.name === "summarize_notes");
    expect(prompt).toBeDefined();

    const tag = prompt?.arguments?.find((argument) => argument.name === "tag");
    expect(tag).toBeDefined();
    expect(tag?.required).toBe(false);
  });

  it("returns one user message that points the model at the notes tools", async () => {
    const response = await rpc(
      "prompts/get",
      { name: "summarize_notes", arguments: {} },
      { name: "summarize_notes" },
    );
    expect(response.error).toBeUndefined();

    const messages = response.result?.messages as
      | { role: string; content: { type: string; text?: string } }[]
      | undefined;
    expect(messages?.length).toBe(1);
    expect(messages?.[0]?.role).toBe("user");
    expect(messages?.[0]?.content.text).toContain("list_notes");
    expect(messages?.[0]?.content.text).toContain("note://");
  });

  it("narrows the summary to the tag when one is given", async () => {
    const response = await rpc(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "Karachi Foods" } },
      { name: "summarize_notes" },
    );
    expect(response.error).toBeUndefined();

    const messages = response.result?.messages as { content: { text?: string } }[] | undefined;
    expect(messages?.[0]?.content.text).toContain("Karachi Foods");
  });
});
