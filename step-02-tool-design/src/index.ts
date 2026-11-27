import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env as bindings } from "cloudflare:workers";
import { z } from "zod";

/**
 * Step 02: account notes for Stockroom's sales reps.
 *
 * The whole point of this step is tool design, because the model never reads
 * this file. It chooses a tool from its name, description and input schema,
 * and it only learns what went wrong from the error we return. So every tool
 * below is written for the model first, and for a human second.
 *
 * Notes are kept in Workers KV (binding NOTES). A Worker's memory is not a
 * store: Cloudflare runs many copies of the Worker and recycles them, so two
 * calls can land on different copies. KV is shared by all of them.
 */

type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
};

const NOTE_PREFIX = "note:";
const PREVIEW_LENGTH = 120;
// KV lists at most 1000 keys per call; notes are a small demo, so one page is
// enough and the limit keeps the reading work bounded.
const MAX_NOTES = 200;

const noteKey = (id: string) => `${NOTE_PREFIX}${id}`;

const preview = (body: string) =>
  body.length <= PREVIEW_LENGTH ? body : `${body.slice(0, PREVIEW_LENGTH - 1)}…`;

async function readNote(id: string): Promise<Note | null> {
  return await bindings.NOTES.get<Note>(noteKey(id), "json");
}

/** Newest first, because a sales rep wants the last call they logged on top. */
async function readAllNotes(): Promise<Note[]> {
  const listed = await bindings.NOTES.list({ prefix: NOTE_PREFIX, limit: MAX_NOTES });
  const notes = await Promise.all(
    listed.keys.map((key) => bindings.NOTES.get<Note>(key.name, "json")),
  );

  return notes
    .filter((note): note is Note => note !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function createStockroomServer(): McpServer {
  const server = new McpServer({
    name: "stockroom-sales-assistant",
    version: "2.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the account notes saved for Stockroom's customers, newest first, with a short preview of each. Use it first when the user asks what notes exist, or when you need a note's id before reading or deleting it.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("How many notes to return, newest first. Defaults to 10."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const notes = (await readAllNotes()).slice(0, limit ?? 10);
      const summary =
        notes.length === 0
          ? "There are no account notes yet."
          : `${notes.length} note${notes.length === 1 ? "" : "s"}: ${notes
              .map((note) => `"${note.title}" (id ${note.id})`)
              .join(", ")}. Call get_note with an id to read one in full.`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          count: notes.length,
          notes: notes.map((note) => ({
            id: note.id,
            title: note.title,
            preview: preview(note.body),
            createdAt: note.createdAt,
          })),
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Return one account note in full by its id. Use it when the user refers to a specific note, or after list_notes showed the note they mean. The id comes from list_notes or create_note; never invent one.",
      inputSchema: z.object({
        id: z
          .uuid()
          .describe("The note id exactly as list_notes or create_note returned it."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (!note) {
        // A wrong id is the caller's mistake and fixable, so say what to do
        // next instead of throwing an opaque error.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note with id "${id}" exists. Call list_notes to see the ids that do exist, or create_note to add one.`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `"${note.title}" (saved ${note.createdAt}): ${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note and return its id. Use it when the user tells you something worth remembering about a customer, such as a call, a promise or a follow-up date. Do not use it to overwrite an existing note: there is no update tool in this step, so save a new note instead.",
      inputSchema: z.object({
        title: z
          .string()
          .min(3)
          .max(120)
          .describe("A short headline, for example 'Karachi Foods wants a price list'."),
        body: z
          .string()
          .min(1)
          .max(4000)
          .describe("The note itself, in the user's words, including names, dates and next steps."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ title, body }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: new Date().toISOString(),
      };

      await bindings.NOTES.put(noteKey(note.id), JSON.stringify(note));

      return {
        content: [{ type: "text", text: `Saved note "${note.title}" with id ${note.id}.` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its id. Use it only when the user clearly asks to remove a specific note, and confirm which note with them first, because the note cannot be restored. Get the id from list_notes.",
      inputSchema: z.object({
        id: z
          .uuid()
          .describe("The id of the note to delete, exactly as list_notes returned it."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        // Deleting the same note twice ends in the same state.
        idempotentHint: true,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Nothing was deleted: no note with id "${id}" exists. Call list_notes to see the ids that do exist.`,
            },
          ],
        };
      }

      await bindings.NOTES.delete(noteKey(id));

      return {
        content: [{ type: "text", text: `Deleted note "${note.title}".` }],
        structuredContent: { deleted: { id: note.id, title: note.title } },
      };
    },
  );

  return server;
}

// Created once per Worker instance. It is only a router: for every request it
// calls the factory above, which builds a brand-new McpServer with fresh tools.
// Nothing about a request is kept here, and the notes live in KV, not in memory.
const handler = createMcpHandler(createStockroomServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
