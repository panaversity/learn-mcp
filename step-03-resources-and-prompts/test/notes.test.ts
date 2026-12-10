import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";

const META = {
  [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
  [CLIENT_CAPABILITIES_META_KEY]: {},
  [CLIENT_INFO_META_KEY]: { name: "step-02-test", version: "0.0.0" },
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface McpContent {
  type: string;
  text?: string;
}

interface McpToolResult {
  structuredContent?: unknown;
  isError?: boolean;
  content?: McpContent[];
}

interface NoteLike {
  note_id: string;
  title: string;
  content: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

let id = 0;

async function callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
  id += 1;
  const res = await SELF.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args, _meta: META } }),
  });
  expect(res.status).toBe(200);
  const payload = await readMcpResponse(res);
  return payload.result;
}

async function readMcpResponse(res: Response): Promise<{ result: McpToolResult }> {
  const ctype = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (ctype.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse((dataLine ?? "data:{}").slice(5).trim());
  }
  return JSON.parse(raw);
}

async function clearNotes(): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await env.NOTES.list({ prefix: "note:", ...(cursor !== undefined ? { cursor } : {}) });
    for (const key of listed.keys) await env.NOTES.delete(key.name);
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor !== undefined);
}

function createdNote(result: McpToolResult): NoteLike {
  const structured = result.structuredContent as { note?: NoteLike } | undefined;
  expect(structured?.note).toBeDefined();
  return structured!.note!;
}

beforeEach(async () => {
  await clearNotes();
});

describe("Step 02 notes tools", () => {
  it("list_notes returns empty list and then persistent notes without memory-only state", async () => {
    const empty = await callTool("list_notes", {});
    expect(empty.isError).not.toBe(true);
    expect(empty.structuredContent).toEqual({ notes: [], count: 0, next_cursor: null, list_complete: true });

    const created = await callTool("create_note", { title: "Karachi Foods", content: "called Ali; wants price list Friday", tags: ["sales"] });
    const note = createdNote(created);
    expect(note.note_id).toMatch(UUID_REGEX);

    const listed = await callTool("list_notes", {});
    const listStructured = listed.structuredContent as { notes: NoteLike[]; count: number; next_cursor: string | null; list_complete: boolean };
    expect(listStructured.count).toBe(1);
    expect(listStructured.notes[0]?.note_id).toBe(note.note_id);
    expect(listStructured.list_complete).toBe(true);
  });

  it("list_notes readable text includes note_id and title and mentions get_note", async () => {
    const created = await callTool("create_note", { title: "Karachi Foods", content: "called Ali; wants price list Friday", tags: ["sales"] });
    const note = createdNote(created);

    const listed = await callTool("list_notes", {});
    const text = listed.content?.[0]?.text ?? "";

    expect(text).toContain(`note_id: ${note.note_id}`);
    expect(text).toContain(`title: ${note.title}`);
    expect(text).toContain("get_note");
    expect(text).toContain("note_id");
    expect((listed.structuredContent as { notes: NoteLike[] }).notes[0]?.note_id).toBe(note.note_id);
  });

  it("create_note trims title/tags, creates UUID, timestamps, structured output and KV record", async () => {
    const result = await callTool("create_note", { title: "  Called Ali  ", content: "wants price list Friday", tags: [" sales ", "Karachi"] });
    expect(result.isError).not.toBe(true);
    const note = createdNote(result);
    expect(note.note_id).toMatch(UUID_REGEX);
    expect(note.title).toBe("Called Ali");
    expect(note.content).toBe("wants price list Friday");
    expect(note.tags).toEqual(["sales", "Karachi"]);
    expect(note.created_at).toMatch(ISO_REGEX);
    expect(note.updated_at).toMatch(ISO_REGEX);
    expect(note.created_at).toBe(note.updated_at);
    expect(result.content?.[0]?.text).toContain(note.note_id);

    const raw = await env.NOTES.get(`note:${note.note_id}`);
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw ?? "null") as unknown;
    expect(stored).toMatchObject({ note_id: note.note_id, title: "Called Ali", tags: ["sales", "Karachi"] });
  });

  it("get_note returns structured note for existing note and recoverable NOTE_NOT_FOUND for missing note", async () => {
    const created = await callTool("create_note", { title: "Ali", content: "Friday price list", tags: [] });
    const note = createdNote(created);

    const found = await callTool("get_note", { note_id: note.note_id });
    expect(found.isError).not.toBe(true);
    expect(found.structuredContent).toEqual({ note });

    const missing = await callTool("get_note", { note_id: "00000000-0000-4000-8000-000000000000" });
    expect(missing.isError).toBe(true);
    expect(missing.content?.[0]?.text).toContain("NOTE_NOT_FOUND");
    expect(missing.structuredContent).toBeUndefined();
  });

  it("delete_note removes KV record, returns structured output and recoverable missing error", async () => {
    const created = await callTool("create_note", { title: "Temporary", content: "delete me", tags: [] });
    const note = createdNote(created);

    const deleted = await callTool("delete_note", { note_id: note.note_id });
    expect(deleted.isError).not.toBe(true);
    expect(deleted.structuredContent).toEqual({ deleted: true, note_id: note.note_id });
    expect(await env.NOTES.get(`note:${note.note_id}`)).toBeNull();

    const after = await callTool("get_note", { note_id: note.note_id });
    expect(after.isError).toBe(true);

    const missing = await callTool("delete_note", { note_id: note.note_id });
    expect(missing.isError).toBe(true);
    expect(missing.content?.[0]?.text).toContain("NOTE_NOT_FOUND");
  });

  it("list_notes supports limit and cursor without duplicating persistent KV notes", async () => {
    await callTool("create_note", { title: "A", content: "", tags: [] });
    await callTool("create_note", { title: "B", content: "", tags: [] });
    await callTool("create_note", { title: "C", content: "", tags: [] });

    const first = await callTool("list_notes", { limit: 1 });
    const firstStructured = first.structuredContent as { notes: NoteLike[]; count: number; next_cursor: string | null; list_complete: boolean };
    expect(firstStructured.count).toBe(1);
    expect(firstStructured.list_complete).toBe(false);
    expect(firstStructured.next_cursor).not.toBeNull();

    const second = await callTool("list_notes", { limit: 1, cursor: firstStructured.next_cursor ?? undefined });
    const secondStructured = second.structuredContent as { notes: NoteLike[]; count: number };
    expect(secondStructured.count).toBe(1);
    expect(secondStructured.notes[0]?.note_id).not.toBe(firstStructured.notes[0]?.note_id);
  });

  it("rejects invalid create_note inputs without crashing Worker", async () => {
    const valid = { title: "ok", content: "ok", tags: [] };
    const invalidCases: Record<string, unknown>[] = [
      { ...valid, title: "" },
      { ...valid, title: "   " },
      { ...valid, title: "x".repeat(201) },
      { content: "missing title", tags: [] },
      { title: "missing content", tags: [] },
      { ...valid, content: "x".repeat(10_001) },
      { ...valid, tags: Array.from({ length: 21 }, () => "tag") },
      { ...valid, tags: [""] },
      { ...valid, tags: ["   "] },
      { ...valid, tags: ["x".repeat(51)] },
      { ...valid, tags: "sales" },
      { ...valid, note_id: "00000000-0000-4000-8000-000000000000" },
      { ...valid, company_id: "not-accepted" },
      { ...valid, unexpected: true },
    ];

    for (const args of invalidCases) {
      const result = await callTool("create_note", args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    }
    expect(((await callTool("list_notes", {})).structuredContent as { count: number }).count).toBe(0);
  });

  it("rejects invalid note_id and list arguments recoverably", async () => {
    for (const name of ["get_note", "delete_note"]) {
      const invalidId = await callTool(name, { note_id: "not-a-uuid" });
      expect(invalidId.isError).toBe(true);
      const missingId = await callTool(name, {});
      expect(missingId.isError).toBe(true);
    }

    for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: "1" }, { cursor: "" }, { unknown: true }]) {
      const result = await callTool("list_notes", args);
      expect(result.isError).toBe(true);
    }
  });

  it("does not accept tenant identity in tool input", async () => {
    const result = await callTool("create_note", { title: "x", content: "y", tags: [], company_id: "other-company", user_id: "other-user" });
    expect(result.isError).toBe(true);
    expect(((await callTool("list_notes", {})).structuredContent as { count: number }).count).toBe(0);
  });
});
