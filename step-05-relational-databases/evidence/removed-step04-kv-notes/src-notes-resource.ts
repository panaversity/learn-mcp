import {
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
  type ReadResourceResult,
  type Resource,
  type Variables,
} from "@modelcontextprotocol/server";
import type { Note } from "./notes.js";
import { readNote } from "./notes-kv.js";
import type { TenantContext } from "./tenant/tenant.js";

// Step 03/04 MCP *Resources* on top of the notes *tools*.
// Resources are read-only; tenant scope comes from verified request context, never tool/resource input.

export const NOTE_URI_SCHEME = "note" as const;
export const NOTE_URI_TEMPLATE = "note://{id}" as const;
export const NOTE_RESOURCE_NAME = "note" as const;
export const NOTE_RESOURCE_MIME_TYPE = "text/plain" as const;

export function noteResourceUri(noteId: string): string {
  return `${NOTE_URI_SCHEME}://${noteId}`;
}

export function noteToResource(note: Note): Resource {
  return {
    uri: noteResourceUri(note.note_id),
    name: note.title,
    title: note.title,
    description: note.tags.length > 0 ? `Note tagged: ${note.tags.join(", ")}` : "Account note.",
    mimeType: NOTE_RESOURCE_MIME_TYPE,
  };
}

async function listAllNoteResources(kv: KVNamespace, ctx: TenantContext): Promise<Resource[]> {
  const resources: Resource[] = [];
  let cursor: string | undefined;
  // Only list this org + this user's key prefix.
  const prefix = `org:${ctx.orgId}:user:${ctx.userId}:note:`;
  do {
    const listed = await kv.list({ prefix, ...(cursor !== undefined ? { cursor } : {}) });
    for (const key of listed.keys) {
      const noteId = key.name.slice(prefix.length);
      const note = await readNote(kv, ctx, noteId);
      if (note !== null) resources.push(noteToResource(note));
    }
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor !== undefined);
  return resources;
}

export async function listNoteResources(kv: KVNamespace, ctx: TenantContext): Promise<{ resources: Resource[] }> {
  return { resources: await listAllNoteResources(kv, ctx) };
}

function variableString(variables: Variables, name: string): string | undefined {
  const value = variables[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

export function parseNoteUri(uri: URL, variables?: Variables): string | null {
  if (uri.protocol !== `${NOTE_URI_SCHEME}:`) return null;
  if (uri.search !== "" || uri.hash !== "") return null;
  if (uri.pathname !== "") return null;

  const raw = (variables && variableString(variables, "id")) ?? uri.host;
  const noteId = raw.trim();
  if (noteId === "") return null;
  if (uri.username !== "" || uri.password !== "" || uri.port !== "") return null;
  if (uri.host !== noteId) return null;
  return noteId;
}

export async function readNoteResource(
  kv: KVNamespace,
  ctx: TenantContext,
  uri: URL,
  variables: Variables,
): Promise<ReadResourceResult> {
  const noteId = parseNoteUri(uri, variables);
  if (noteId === null) {
    throw new ResourceNotFoundError(uri.href, `Malformed note resource URI; expected ${NOTE_URI_TEMPLATE}.`);
  }

  const note = await readNote(kv, ctx, noteId);
  if (note === null) throw new ResourceNotFoundError(uri.href, `Note ${noteId} was not found.`);

  return { contents: [{ uri: uri.href, mimeType: NOTE_RESOURCE_MIME_TYPE, text: note.content }] };
}

export function registerNoteResources(server: McpServer, kv: KVNamespace, ctx: TenantContext): void {
  server.registerResource(
    NOTE_RESOURCE_NAME,
    new ResourceTemplate(NOTE_URI_TEMPLATE, { list: async () => listNoteResources(kv, ctx) }),
    {
      title: "Stockroom note",
      description:
        "One account note as read-only text at note://{id}. `resources/list` returns this caller's tenant-scoped notes; `resources/read` returns note body as text/plain.",
      mimeType: NOTE_RESOURCE_MIME_TYPE,
    },
    async (uri, variables) => readNoteResource(kv, ctx, uri, variables),
  );
}
