import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import {
  CreateNoteInput,
  DeleteNoteInput,
  DeleteNoteOutput,
  GetNoteInput,
  ListNotesInput,
  ListNotesOutput,
  NoteOutput,
  type Note,
} from "./notes.js";
import { deleteNote, getNotesKv, listNotes, readNote, writeNote } from "./notes-kv.js";
import { registerNoteResources } from "./notes-resource.js";
import { registerSummarizeNotesPrompt } from "./summarize-notes.js";

const SERVER_INFO = { name: "stockroom-inventory-step-03", version: "0.0.0" } as const;

function toolError(code: string, message: string) {
  return {
    content: [{ type: "text" as const, text: `${code}: ${message}` }],
    isError: true,
  };
}

// `notifyResourcesChanged` emits `notifications/resources/list_changed` through
// the handler's notify controls (see `mcp.notify`). Called ONLY after a
// successful `create_note` / `delete_note`; never after reads or failed calls.
function makeServer(notifyResourcesChanged: () => void): McpServer {
  const server = new McpServer(SERVER_INFO, {
    capabilities: {
      tools: { listChanged: false },
      // Step 03: note resources; list-changed notifications; no per-resource `subscribe`.
      resources: { listChanged: true, subscribe: false },
      prompts: { listChanged: false },
    },
  });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List account notes stored in Stockroom, ordered by KV key. Returns structured notes and an opaque cursor; does not create, update, or delete notes.",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      try {
        const listed = await listNotes(getNotesKv(), limit, cursor);
        const readableText = [
          `Found ${listed.notes.length} note(s).`,
          ...listed.notes.map((note) => `note_id: ${note.note_id} | title: ${note.title}`),
          ...(listed.notes.length > 0 ? ["Call get_note with note_id to read the full note."] : []),
          listed.list_complete ? null : "More notes are available with next_cursor.",
        ]
          .filter((line): line is string => line !== null)
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: readableText,
            },
          ],
          structuredContent: {
            notes: listed.notes,
            count: listed.notes.length,
            next_cursor: listed.next_cursor,
            list_complete: listed.list_complete,
          },
        };
      } catch {
        return toolError("NOTES_STORAGE_ERROR", "Could not list notes from KV. Retry later.");
      }
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Fetch one account note by server-generated UUID. Returns structured note fields; does not modify data. If missing, returns recoverable NOTE_NOT_FOUND.",
      inputSchema: GetNoteInput,
      outputSchema: NoteOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ note_id }) => {
      try {
        const note = await readNote(getNotesKv(), note_id);
        if (note === null) {
          return toolError("NOTE_NOT_FOUND", `Note ${note_id} was not found. Use list_notes to find valid note_id values.`);
        }
        return {
          content: [{ type: "text", text: `Note ${note.note_id}: ${note.title}` }],
          structuredContent: { note },
        };
      } catch {
        return toolError("NOTES_STORAGE_ERROR", "Could not read note from KV. Retry later.");
      }
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Create one account note. Requires trimmed non-empty title and content field (content may be empty); optional max 20 tags. Server generates UUID and timestamps. Does not accept note_id, company, or user IDs.",
      inputSchema: CreateNoteInput,
      outputSchema: NoteOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, content, tags }) => {
      try {
        const now = new Date().toISOString();
        const note: Note = {
          note_id: crypto.randomUUID(),
          title,
          content,
          tags,
          created_at: now,
          updated_at: now,
        };
        await writeNote(getNotesKv(), note);
        // Successful creation changes the resource list -> notify (no-op if no subscriber).
        notifyResourcesChanged();
        return {
          content: [{ type: "text", text: `Created note ${note.note_id}: ${note.title}` }],
          structuredContent: { note },
        };
      } catch {
        return toolError("NOTES_STORAGE_ERROR", "Could not create note in KV. Retry later.");
      }
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently delete one account note by server-generated UUID. Destructive. If missing, returns recoverable NOTE_NOT_FOUND. No company or user IDs are accepted.",
      inputSchema: DeleteNoteInput,
      outputSchema: DeleteNoteOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ note_id }) => {
      try {
        const existing = await readNote(getNotesKv(), note_id);
        if (existing === null) {
          return toolError("NOTE_NOT_FOUND", `Note ${note_id} was not found. Use list_notes to find valid note_id values.`);
        }
        await deleteNote(getNotesKv(), note_id);
        // Successful deletion changes the resource list -> notify (no-op if no subscriber).
        notifyResourcesChanged();
        return {
          content: [{ type: "text", text: `Deleted note ${note_id}.` }],
          structuredContent: { deleted: true, note_id },
        };
      } catch {
        return toolError("NOTES_STORAGE_ERROR", "Could not delete note from KV. Retry later.");
      }
    },
  );

  // Step 03: notes as read-only resources (`note://{id}`) + one `summarize_notes` prompt.
  // Registered AFTER the unchanged Step 02 tools; no duplicate handlers; no KV mutation.
  registerNoteResources(server);
  registerSummarizeNotesPrompt(server);

  return server;
}

// Created ONCE at module scope. The factory returns a fresh McpServer per request.
// Cloudflare `agents/mcp/server` ignores `_env` for factory construction; KV is accessed at call time via `cloudflare:workers` `env`.
// `mcp.notify` is the handler's notify controls; `resourcesChanged()` publishes
// `notifications/resources/list_changed` to open `subscriptions/listen` streams
// on THIS handler (no-op when none are open; in-process bus; not cross-instance).
export const mcp = createMcpHandler(() => makeServer(() => mcp.notify.resourcesChanged()), { route: "/mcp" });

export default {
  fetch(request: Request, _env: Env, ctx: ExecutionContext): Promise<Response> {
    // Pass env through as required by the handler signature. `agents/mcp/server` `_env` is not used for factory env.
    return mcp(request, _env, ctx);
  },
};

