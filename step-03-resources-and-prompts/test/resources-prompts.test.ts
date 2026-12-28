import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcp } from "../src/index.js";

// Step 03: MCP Resources (note://{id}), resource template, summarize_notes prompt,
// and resources list-changed notifications. All KV is local miniflare; no production CRUD.

const META = {
  [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
  [CLIENT_CAPABILITIES_META_KEY]: {},
  [CLIENT_INFO_META_KEY]: { name: "step-03-test", version: "0.0.0" },
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ZERO_UUID = "00000000-0000-4000-8000-000000000000";
const NOTE_URI_TEMPLATE = "note://{id}";

interface McpContent { type: string; text?: string }
interface McpError { code: number; message: string; data?: unknown }
interface McpResult { [k: string]: unknown }
interface McpResponse { result?: McpResult; error?: McpError }

interface NoteLike { note_id: string; title: string; content: string; tags: string[] }
interface ResourceLike { uri: string; name: string; title?: string; description?: string; mimeType?: string }
interface ResourceTemplateLike { name: string; uriTemplate: string; mimeType?: string }
interface PromptLike { name: string; arguments?: { name: string; required?: boolean }[] }

let id = 0;

function parseMcp(raw: string, ctype: string): McpResponse {
  if (ctype.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse((dataLine ?? "data:{}").slice(5).trim()) as McpResponse;
  }
  return JSON.parse(raw) as McpResponse;
}

async function rpc(method: string, params: Record<string, unknown> = {}, mcpName?: string): Promise<McpResponse & { status: number }> {
  id += 1;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (mcpName !== undefined) headers["Mcp-Name"] = mcpName;
  const res = await SELF.fetch("http://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
  const raw = await res.text();
  return { ...parseMcp(raw, res.headers.get("content-type") ?? ""), status: res.status };
}

async function callTool(name: string, args: Record<string, unknown>): Promise<McpResponse> {
  return rpc("tools/call", { name, arguments: args }, name);
}

async function clearNotes(): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await env.NOTES.list({ prefix: "note:", ...(cursor !== undefined ? { cursor } : {}) });
    for (const key of listed.keys) await env.NOTES.delete(key.name);
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor !== undefined);
}

async function kvSnapshot(): Promise<string> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const listed = await env.NOTES.list({ prefix: "note:", ...(cursor !== undefined ? { cursor } : {}) });
    keys.push(...listed.keys.map((k) => k.name));
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor !== undefined);
  const values = await Promise.all(keys.sort().map(async (k) => `${k}=${await env.NOTES.get(k)}`));
  return values.join("\n");
}

function createdNote(res: McpResponse): NoteLike {
  const structured = (res.result?.structuredContent ?? {}) as { note?: NoteLike };
  expect(structured.note, JSON.stringify(res)).toBeDefined();
  return structured.note!;
}

async function makeNote(title = "Ali", content = "Friday price list", tags: string[] = []): Promise<NoteLike> {
  const created = await callTool("create_note", { title, content, tags });
  expect(created.result?.isError).not.toBe(true);
  return createdNote(created);
}

beforeEach(async () => { await clearNotes(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("Step 03 resources: note://{id}", () => {
  it("resources/list is empty before creation and lists a note resource afterwards", async () => {
    const before = await rpc("resources/list");
    expect(before.error).toBeUndefined();
    expect((before.result?.resources as ResourceLike[]) ?? []).toEqual([]);

    const note = await makeNote("Karachi Foods", "called Ali; wants price list Friday", ["sales"]);

    const after = await rpc("resources/list");
    const resources = (after.result?.resources as ResourceLike[]) ?? [];
    expect(resources).toHaveLength(1);
    const r = resources[0]!;
    expect(r.uri).toBe(`note://${note.note_id}`);
    expect(note.note_id).toMatch(UUID_REGEX);
    expect(r.mimeType).toBe("text/plain");
    expect(r.name).toBe(note.title);
  });

  it("resources/list removes a note after successful delete", async () => {
    const note = await makeNote();
    expect(((await rpc("resources/list")).result?.resources as ResourceLike[]) ?? []).toHaveLength(1);
    const deleted = await callTool("delete_note", { note_id: note.note_id });
    expect(deleted.result?.isError).not.toBe(true);
    expect(((await rpc("resources/list")).result?.resources as ResourceLike[]) ?? []).toEqual([]);
  });

  it("resource URI is exactly note://{note_id}", async () => {
    const note = await makeNote("Title", "body");
    const resources = ((await rpc("resources/list")).result?.resources as ResourceLike[]) ?? [];
    expect(resources[0]?.uri).toBe(`note://${note.note_id}`);
    expect(resources[0]?.uri.startsWith("note://")).toBe(true);
  });

  it("resources/read returns the note text as text/plain", async () => {
    const note = await makeNote("Ali", "hello world", ["x"]);
    const uri = `note://${note.note_id}`;
    const res = await rpc("resources/read", { uri }, uri);
    expect(res.error).toBeUndefined();
    const contents = (res.result?.contents as { uri: string; mimeType: string; text: string }[]) ?? [];
    expect(contents).toHaveLength(1);
    expect(contents[0]?.uri).toBe(uri);
    expect(contents[0]?.mimeType).toBe("text/plain");
    expect(contents[0]?.text).toBe("hello world");
  });

  it("resources/read returns note text, not title/tags wrapper", async () => {
    const note = await makeNote("MyTitle", "ONLY-THE-BODY", ["sales"]);
    const uri = `note://${note.note_id}`;
    const res = await rpc("resources/read", { uri }, uri);
    const contents = (res.result?.contents as { text: string }[]) ?? [];
    expect(contents[0]?.text).toBe("ONLY-THE-BODY");
  });

  it("unknown note id -> recoverable error, no crash, no KV change", async () => {
    await makeNote();
    const before = await kvSnapshot();
    const uri = `note://${ZERO_UUID}`;
    const res = await rpc("resources/read", { uri }, uri);
    expect(res.status).toBe(200);
    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
    expect(JSON.stringify(res.error)).toContain(ZERO_UUID);
    expect(await kvSnapshot()).toBe(before);
  });

  it("malformed resource URIs -> recoverable error, no crash, no KV change", async () => {
    const note = await makeNote("Ali", "body");
    const before = await kvSnapshot();
    const noteId = note.note_id;
    const malformed = [
      "note://",
      "note:///",
      `note://${noteId}/extra`,
      `note://${noteId}/`,
      `note://${noteId}?x=1`,
      `note://${noteId}#frag`,
      "note://not-a-uuid-but-still-a-name",
      "not a uri at all",
      "note:",
    ];
    for (const uri of malformed) {
      const res = await rpc("resources/read", { uri }, uri);
      expect(res.status).toBe(200);
      expect(res.result, uri).toBeUndefined();
      expect(res.error, uri).toBeDefined();
      expect(res.error!.code, uri).toBe(-32602);
    }
    // wrong scheme is not a note resource
    const wrong = await rpc("resources/read", { uri: "foo://x" }, "foo://x");
    expect(wrong.result).toBeUndefined();
    expect(wrong.error?.code).toBe(-32602);
    expect(await kvSnapshot()).toBe(before);
  });

  it("resources are read-only: no KV mutation from list/read", async () => {
    const note = await makeNote("Ali", "body", ["sales"]);
    const before = await kvSnapshot();
    await rpc("resources/list");
    await rpc("resources/templates/list");
    const uri = `note://${note.note_id}`;
    await rpc("resources/read", { uri }, uri);
    expect(await kvSnapshot()).toBe(before);
  });
});

describe("Step 03 resource template: note://{id}", () => {
  it("resources/templates/list returns the note://{id} template", async () => {
    const res = await rpc("resources/templates/list");
    expect(res.error).toBeUndefined();
    const templates = (res.result?.resourceTemplates as ResourceTemplateLike[]) ?? [];
    expect(templates).toHaveLength(1);
    expect(templates[0]?.uriTemplate).toBe(NOTE_URI_TEMPLATE);
    expect(templates[0]?.name).toBe("note");
    expect(templates[0]?.mimeType).toBe("text/plain");
  });

  it("template lists notes (template list callback) and reads matching URIs", async () => {
    const note = await makeNote("Ali", "body", ["sales"]);
    const templates = ((await rpc("resources/templates/list")).result?.resourceTemplates as ResourceTemplateLike[]) ?? [];
    expect(templates[0]?.uriTemplate).toBe(NOTE_URI_TEMPLATE);
    const resources = ((await rpc("resources/list")).result?.resources as ResourceLike[]) ?? [];
    expect(resources.map((r) => r.uri)).toContain(`note://${note.note_id}`);
  });
});

describe("Step 03 prompt: summarize_notes", () => {
  it("prompts/list includes summarize_notes with optional tag argument", async () => {
    const res = await rpc("prompts/list");
    expect(res.error).toBeUndefined();
    const prompts = (res.result?.prompts as PromptLike[]) ?? [];
    const summarize = prompts.find((p) => p.name === "summarize_notes");
    expect(summarize, JSON.stringify(res)).toBeDefined();
    const args = summarize!.arguments ?? [];
    const tag = args.find((a) => a.name === "tag");
    expect(tag, JSON.stringify(args)).toBeDefined();
    expect(tag!.required).toBe(false);
    // tag is the only argument
    expect(args.filter((a) => a.required === true)).toEqual([]);
  });

  it("prompts/get summarize_notes without tag -> instructions to use notes tools + resources; no side effects", async () => {
    await makeNote("Ali", "body", ["sales"]);
    const before = await kvSnapshot();
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    expect(res.error).toBeUndefined();
    const messages = (res.result?.messages as { role: string; content: McpContent }[]) ?? [];
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages[0]?.role).toBe("user");
    const text = messages[0]?.content.text ?? "";
    expect(text.toLowerCase()).toContain("summar");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    // no tag filter instruction
    expect(text).not.toContain('tagged "');
    expect(await kvSnapshot()).toBe(before);
  });

  it("prompts/get summarize_notes with optional tag -> filters to that tag; no side effects", async () => {
    await makeNote("Sales note", "body", ["sales"]);
    const before = await kvSnapshot();
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "sales" } }, "summarize_notes");
    expect(res.error).toBeUndefined();
    const messages = (res.result?.messages as { role: string; content: McpContent }[]) ?? [];
    const text = messages[0]?.content.text ?? "";
    expect(text).toContain('tagged "sales"');
    expect(text).toContain('tag "sales"');
    expect(await kvSnapshot()).toBe(before);
  });

  it("prompts/get also works with no arguments field", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes" }, "summarize_notes");
    expect(res.error).toBeUndefined();
    expect((res.result?.messages as unknown[])?.length).toBeGreaterThanOrEqual(1);
  });

  it("invalid tag (empty) and unknown extra args are rejected safely; no side effects", async () => {
    const before = await kvSnapshot();
    const emptyTag = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "" } }, "summarize_notes");
    expect(emptyTag.result).toBeUndefined();
    expect(emptyTag.error?.code).toBe(-32602);
    const extra = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "x", foo: "y" } }, "summarize_notes");
    expect(extra.result).toBeUndefined();
    expect(extra.error?.code).toBe(-32602);
    // prompt arguments are string-only; non-string tag is rejected safely
    const nonString = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: 123 } }, "summarize_notes");
    expect(nonString.result).toBeUndefined();
    expect(nonString.error).toBeDefined();
    expect(await kvSnapshot()).toBe(before);
  });

  it("prompt does not create/modify notes", async () => {
    const before = await kvSnapshot();
    await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "x" } }, "summarize_notes");
    expect(await kvSnapshot()).toBe(before);
  });
});

describe("Step 03 resource list-changed notifications", () => {
  it("emits notifications/resources/list_changed (mcp.notify.resourcesChanged) after successful create_note only", async () => {
    const spy = vi.spyOn(mcp.notify, "resourcesChanged");
    const note = await makeNote();
    expect(spy).toHaveBeenCalledTimes(1);
    // reads do not notify
    await callTool("list_notes", {});
    await callTool("get_note", { note_id: note.note_id });
    await rpc("resources/list");
    await rpc("resources/templates/list");
    const uri = `note://${note.note_id}`;
    await rpc("resources/read", { uri }, uri);
    await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("emits on successful delete_note only (not on missing note)", async () => {
    const spy = vi.spyOn(mcp.notify, "resourcesChanged");
    const note = await makeNote();
    expect(spy).toHaveBeenCalledTimes(1); // create
    const deleted = await callTool("delete_note", { note_id: note.note_id });
    expect(deleted.result?.isError).not.toBe(true);
    expect(spy).toHaveBeenCalledTimes(2); // + delete
    // failed delete (already gone) does not notify
    const missing = await callTool("delete_note", { note_id: note.note_id });
    expect(missing.result?.isError).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    // failed delete (unknown id) does not notify
    await callTool("delete_note", { note_id: ZERO_UUID });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("does not emit on failed or invalid create_note", async () => {
    const spy = vi.spyOn(mcp.notify, "resourcesChanged");
    // invalid input rejected by schema -> handler never runs
    const bad = await callTool("create_note", { title: "", content: "x", tags: [] });
    expect(bad.result?.isError ?? bad.error).toBeTruthy();
    // extra/forbidden fields rejected
    await callTool("create_note", { title: "x", content: "y", tags: [], note_id: ZERO_UUID });
    await callTool("create_note", { title: "x", tags: [] });
    expect(spy).not.toHaveBeenCalled();
  });

  it("no notification on read operations", async () => {
    const spy = vi.spyOn(mcp.notify, "resourcesChanged");
    await callTool("list_notes", {});
    await rpc("resources/list");
    await rpc("resources/templates/list");
    await rpc("prompts/list");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("Step 03 preserves Step 02 tools", () => {
  it("all four Step 02 tools remain available", async () => {
    const res = await rpc("tools/list");
    const tools = ((res.result?.tools as { name: string }[]) ?? []).map((t) => t.name).sort();
    expect(tools).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
  });
});
