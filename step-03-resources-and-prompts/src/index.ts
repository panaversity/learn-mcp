import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env as bindings } from "cloudflare:workers";
import { z } from "zod";

/**
 * Step 03: the same notes, reachable all three ways.
 *
 * Tools (the model picks them), resources (the app or user attaches them) and
 * one prompt (the person picks it). The data and the storage are unchanged from
 * step 02, so the interesting part of this step is the design: each feature is
 * exposed through the primitive whose owner would reach for it.
 *
 * Notes are still in Workers KV (binding NOTES), because a Worker's memory is
 * not a store: Cloudflare runs many copies and recycles them.
 */

type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
};

const NOTE_PREFIX = "note:";
// Resources live at a fixed address, so every note has a stable URI. The host
// app shows these in its attach menu and reads them with resources/read.
const NOTE_URI_PREFIX = "note://";
const PREVIEW_LENGTH = 120;
// KV lists at most 1000 keys per call; notes are a small demo, so one page is
// enough and the limit keeps the reading work bounded.
const MAX_NOTES = 200;

const noteKey = (id: string) => `${NOTE_PREFIX}${id}`;
const noteUri = (id: string) => `${NOTE_URI_PREFIX}${id}`;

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
    version: "3.0.0",
  });

  // ---------------------------------------------------------------------------
  // Tools: the model decides when to call these.
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the account notes saved for Stockroom's customers, newest first, with a short preview of each. Use it first when the user asks what notes exist, or when you need a note's id before reading or deleting it. Every note also has a resource URI (note://<id>) that the user can attach to the chat instead.",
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
            // The same note, addressed as a resource.
            uri: noteUri(note.id),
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
      // The resource list just grew, so tell clients that are listening.
      notesChanged();

      return {
        content: [
          {
            type: "text",
            text: `Saved note "${note.title}" with id ${note.id}. It is also available as the resource ${noteUri(note.id)}.`,
          },
        ],
        structuredContent: { note, uri: noteUri(note.id) },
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
      // A URI that used to resolve no longer does, so tell clients that listen.
      notesChanged();

      return {
        content: [{ type: "text", text: `Deleted note "${note.title}".` }],
        structuredContent: { deleted: { id: note.id, title: note.title } },
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Resources: the app or the user decides what to attach. One template covers
  // every note, and listing through the template keeps the list and the reads
  // in step with the same KV data the tools use.
  // ---------------------------------------------------------------------------

  const notes = new ResourceTemplate(noteUri("{id}"), {
    list: async () => {
      const all = await readAllNotes();

      return {
        resources: all.map((note) => ({
          uri: noteUri(note.id),
          name: note.title,
          title: note.title,
          description: `Account note saved ${note.createdAt}`,
          mimeType: "text/plain",
        })),
      };
    },
  });

  server.registerResource(
    "account-note",
    notes,
    {
      title: "Account note",
      description:
        "One saved account note, as plain text. Attach it to the chat when the user wants the note itself rather than a tool call.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const note = await readNote(id);
      if (!note) {
        // A resource that does not exist is an error on the URI, not a tool
        // result: the host asked for an address that is gone.
        throw new ResourceNotFoundError(
          uri.href,
          `No note with id "${id}" exists. It may have been deleted; call list_notes for the notes that do exist.`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.body}\n\n(saved ${note.createdAt})`,
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Prompt: the person picks it, usually from a menu. Kept to one, because
  // prompts have largely been replaced by skills (step 10).
  // ---------------------------------------------------------------------------

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize account notes",
      description:
        "A ready-made request for a short summary of the week's account notes, optionally about one customer or topic.",
      argsSchema: z.object({
        tag: z
          .string()
          .min(1)
          .max(60)
          .optional()
          .describe(
            "Optional customer name or topic to focus on, for example 'Karachi Foods'. Leave it out to summarise every note.",
          ),
      }),
    },
    ({ tag }) => ({
      description: tag
        ? `Summarise the account notes about ${tag}.`
        : "Summarise the week's account notes.",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Summarise Stockroom's account notes for the week.",
              "",
              "1. Call list_notes with limit 20 to see what exists.",
              "2. Read the notes that matter: call get_note with an id, or read the note's note:// resource when you need the exact text.",
              tag
                ? `3. Only include notes whose title or body mentions ${tag}. If none do, say so plainly instead of guessing.`
                : "3. Group the notes by customer and put anything with a date first, because those are the follow-ups.",
              "",
              "Keep it short: one line per customer, then a list of what to do next. Do not invent notes that are not in the results.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}

// Created once per Worker instance, so every request shares its event bus and a
// list-changed notification can reach a client that opened a
// subscriptions/listen stream on this same instance.
const handler = createMcpHandler(createStockroomServer);

/**
 * Tell listening clients that the set of note resources changed.
 *
 * This only reaches clients with an open `subscriptions/listen` stream on this
 * handler. In the stateless server of this step most clients never open one, so
 * nothing happens for them and that is fine: they call resources/list when they
 * need the list, and the resource that was deleted answers resources/read with a
 * clear "not found" error.
 */
function notesChanged(): void {
  handler.notify.resourcesChanged();
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
