import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * The tests talk to the Worker's own /mcp endpoint, so they exercise the same
 * path a client does: schema validation, the tool body, and KV.
 *
 * Each request stands alone (no session), and the notes are in KV rather than
 * in the Worker's memory, which the "separate requests" tests rely on.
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

async function createNote(title: string, body: string): Promise<{ id: string; title: string }> {
  const result = await callTool("create_note", { title, body });
  expect(result.isError).toBeFalsy();
  const note = result.structuredContent?.note as { id: string; title: string };
  expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
  return note;
}

describe("create_note and get_note", () => {
  it("keeps a note across two separate requests", async () => {
    const created = await createNote(
      "Karachi Foods wants a price list",
      "Called Ali at Karachi Foods. He wants the new price list by Friday.",
    );

    // A second request, which Cloudflare may answer with a different copy of
    // the Worker. It only finds the note because the note is in KV.
    const read = await callTool("get_note", { id: created.id });
    expect(read.isError).toBeFalsy();
    const note = read.structuredContent?.note as { title: string; body: string };
    expect(note.title).toBe("Karachi Foods wants a price list");
    expect(note.body).toContain("price list by Friday");
  });

  it("rejects a title that is too short before the tool body runs", async () => {
    const result = await callTool("create_note", { title: "ab", body: "too short a title" });
    expect(result.isError).toBe(true);
  });

  it("explains an unknown id instead of throwing", async () => {
    const result = await callTool("get_note", { id: "00000000-0000-4000-8000-000000000000" });
    expect(result.isError).toBe(true);
    expect(String(result.content?.[0]?.text)).toContain("list_notes");
  });

  it("rejects an id that is not a uuid", async () => {
    const result = await callTool("get_note", { id: "note-1" });
    expect(result.isError).toBe(true);
  });
});

describe("list_notes", () => {
  it("lists notes newest first with a preview, not the whole body", async () => {
    const longBody = "x".repeat(400);
    await createNote("Older note", "First call of the day.");
    await createNote("Newest note", longBody);

    const result = await callTool("list_notes", {});
    expect(result.isError).toBeFalsy();

    const notes = result.structuredContent?.notes as { title: string; preview: string }[];
    expect(result.structuredContent?.count).toBe(notes.length);
    expect(notes[0]?.title).toBe("Newest note");
    // The list stays small enough for a model's context.
    expect(notes[0]?.preview.length).toBeLessThanOrEqual(120);
  });

  it("honours the limit", async () => {
    for (let index = 1; index <= 3; index += 1) {
      await createNote(`Note ${index}`, `Body ${index}`);
    }

    const result = await callTool("list_notes", { limit: 2 });
    expect(result.structuredContent?.count).toBe(2);
  });
});

describe("delete_note", () => {
  it("deletes the note and then says it is gone", async () => {
    const created = await createNote("Remove me", "This note should not survive.");

    const deleted = await callTool("delete_note", { id: created.id });
    expect(deleted.isError).toBeFalsy();

    const afterDelete = await callTool("get_note", { id: created.id });
    expect(afterDelete.isError).toBe(true);
  });

  it("tells the model that nothing was deleted for an unknown id", async () => {
    const result = await callTool("delete_note", { id: "00000000-0000-4000-8000-000000000001" });
    expect(result.isError).toBe(true);
    expect(String(result.content?.[0]?.text)).toContain("Nothing was deleted");
  });
});

describe("statelessness", () => {
  it("answers 20 concurrent creates without mixing them up", async () => {
    const titles = Array.from({ length: 20 }, (_, index) => `Rep note ${index + 1}`);

    const created = await Promise.all(
      titles.map((title, index) =>
        createNote(title, `Body for ${title}`).then((note) => ({ ...note, index })),
      ),
    );

    expect(new Set(created.map((note) => note.id)).size).toBe(titles.length);

    const listed = await callTool("list_notes", { limit: 50 });
    const listedTitles = (listed.structuredContent?.notes as { title: string }[]).map(
      (note) => note.title,
    );
    titles.forEach((title) => expect(listedTitles).toContain(title));
  });
});
