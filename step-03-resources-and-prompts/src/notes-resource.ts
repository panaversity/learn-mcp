import {
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
  type ReadResourceResult,
  type Resource,
  type Variables,
} from "@modelcontextprotocol/server";
import { NOTE_PREFIX, type Note } from "./notes.js";
import { getNotesKv, readNote } from "./notes-kv.js";

// Step 03 adds MCP *Resources* on top of the Step 02 notes *tools*.
// Resources are read-only data at a URI; the host/user chooses what to attach.
// We reuse the unchanged KV note store and note schema; no KV writes happen here.

/** URI scheme for note resources. Each note lives at `note://{id}`. */
export const NOTE_URI_SCHEME = "note" as const;
/** RFC 6570 URI template registered for individual notes. */
export const NOTE_URI_TEMPLATE = "note://{id}" as const;
/** Registered resource name (distinct from the `note://` scheme). */
export const NOTE_RESOURCE_NAME = "note" as const;
/** Note text is exposed as plain text; no JSON envelope. */
export const NOTE_RESOURCE_MIME_TYPE = "text/plain" as const;

/** Build the canonical `note://{id}` URI for a server-generated note id. */
export function noteResourceUri(noteId: string): string {
  return `${NOTE_URI_SCHEME}://${noteId}`;
}

/** Project a stored note into an MCP `Resource` for `resources/list`. */
export function noteToResource(note: Note): Resource {
  return {
    uri: noteResourceUri(note.note_id),
    name: note.title,
    title: note.title,
    description: note.tags.length > 0 ? `Note tagged: ${note.tags.join(", ")}` : "Account note.",
    mimeType: NOTE_RESOURCE_MIME_TYPE,
  };
}

/** KV layout reuse: note keys are `note:{id}`; never list non-note keys. */
async function listAllNoteResources(kv: KVNamespace): Promise<Resource[]> {
  const resources: Resource[] = [];
  let cursor: string | undefined;
  do {
    const listed = await kv.list({ prefix: NOTE_PREFIX, ...(cursor !== undefined ? { cursor } : {}) });
    for (const key of listed.keys) {
      const noteId = key.name.slice(NOTE_PREFIX.length);
      const note = await readNote(kv, noteId);
      if (note !== null) resources.push(noteToResource(note));
    }
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor !== undefined);
  return resources;
}

/**
 * `resources/list` provider for the `note://{id}` template: every stored note
 * as a `note://{id}` resource. Read-only; no KV mutation.
 */
export async function listNoteResources(kv: KVNamespace): Promise<{ resources: Resource[] }> {
  return { resources: await listAllNoteResources(kv) };
}

function variableString(variables: Variables, name: string): string | undefined {
  const value = variables[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

/**
 * Strict `note://{id}` parse. Returns the note id, or `null` if malformed.
 * Rejects wrong scheme, empty id, extra path/query/hash, and anything that
 * is not exactly `note://{id}`.
 */
export function parseNoteUri(uri: URL, variables?: Variables): string | null {
  if (uri.protocol !== `${NOTE_URI_SCHEME}:`) return null;
  // `note://{id}` has no path, query, or fragment (and no trailing slash).
  if (uri.search !== "" || uri.hash !== "") return null;
  if (uri.pathname !== "") return null;

  const raw = (variables && variableString(variables, "id")) ?? uri.host;
  const noteId = raw.trim();
  if (noteId === "") return null;
  // `note://{id}` host must be exactly the id (no auth/userinfo, no port, no path).
  if (uri.username !== "" || uri.password !== "" || uri.port !== "") return null;
  if (uri.host !== noteId) return null;
  return noteId;
}

/**
 * `resources/read` for `note://{id}`: return the note's text as `text/plain`.
 * Unknown note -> `ResourceNotFoundError`; malformed URI -> `ResourceNotFoundError`
 * (recoverable; never crashes the Worker; no KV mutation).
 */
export async function readNoteResource(
  kv: KVNamespace,
  uri: URL,
  variables: Variables,
): Promise<ReadResourceResult> {
  const noteId = parseNoteUri(uri, variables);
  if (noteId === null) {
    throw new ResourceNotFoundError(
      uri.href,
      `Malformed note resource URI; expected ${NOTE_URI_TEMPLATE}.`,
    );
  }

  const note = await readNote(kv, noteId);
  if (note === null) {
    throw new ResourceNotFoundError(uri.href, `Note ${noteId} was not found.`);
  }

  return {
    contents: [
      {
        uri: uri.href,
        mimeType: NOTE_RESOURCE_MIME_TYPE,
        text: note.content,
      },
    ],
  };
}

/**
 * Register the single `note://{id}` resource template. `resources/list` is
 * served from the template's `list` callback; `resources/read` reads note text;
 * `resources/templates/list` advertises `note://{id}`.
 */
export function registerNoteResources(server: McpServer): void {
  server.registerResource(
    NOTE_RESOURCE_NAME,
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      // Required explicitly by the SDK; we enumerate notes from KV.
      list: async () => listNoteResources(getNotesKv()),
    }),
    {
      title: "Stockroom note",
      description:
        "One account note as read-only text at note://{id}. `resources/list` returns every stored note; `resources/read` returns the note body as text/plain.",
      mimeType: NOTE_RESOURCE_MIME_TYPE,
    },
    async (uri, variables) => readNoteResource(getNotesKv(), uri, variables),
  );
}
