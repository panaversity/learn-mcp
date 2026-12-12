import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
  type Resource
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const NOTE_CATEGORIES = ["general", "sales", "support", "billing"] as const;
const NOTE_PREFIX = "note:";

const noteCategorySchema = z.enum(NOTE_CATEGORIES);

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  category: noteCategorySchema,
  createdAt: z.string()
});

const noteMetadataSchema = z.object({
  preview: z.string(),
  category: noteCategorySchema,
  createdAt: z.string()
});

const noteKey = (id: string) => `${NOTE_PREFIX}${id}`;

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true
  };
}

// The SDK's resource-template list callback gets no cursor, so a client cannot
// page through a template's resources. List a capped number and let the
// template read any note by ID.
const NOTES_PAGE_SIZE = 100;
const MAX_LISTED_NOTES = 500;

async function listNoteResources(): Promise<Resource[]> {
  const resources: Resource[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_LISTED_NOTES / NOTES_PAGE_SIZE; page++) {
    const result = await env.NOTES.list({
      prefix: NOTE_PREFIX,
      limit: NOTES_PAGE_SIZE,
      cursor
    }).catch(() => null);

    if (result === null) break;

    for (const key of result.keys) {
      const metadata = noteMetadataSchema.safeParse(key.metadata);
      if (!metadata.success) continue;

      const id = key.name.slice(NOTE_PREFIX.length);

      resources.push({
        uri: `note://${id}`,
        name: id,
        title: metadata.data.preview,
        description: `[${metadata.data.category}] ${metadata.data.preview}`,
        mimeType: "text/plain",
        annotations: {
          audience: ["user"],
          priority: 0.5,
          lastModified: metadata.data.createdAt
        }
      });
    }

    if (result.list_complete) break;
    cursor = result.cursor;
  }

  return resources;
}

function createMcpServer() {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.1.0"
  });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List account notes as short previews with their IDs. Use this when the user asks what notes exist, wants to browse notes, or needs an ID before calling get_note or delete_note. This does not return the full text of a note.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("The maximum number of notes to return, from 1 to 50."),
        cursor: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("The nextCursor value from a previous list_notes result, to fetch the next page.")
      }),
      outputSchema: z.object({
        notes: z.array(
          z.object({
            id: z.string(),
            preview: z.string(),
            category: noteCategorySchema,
            createdAt: z.string()
          })
        ),
        nextCursor: z.string().optional()
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ limit, cursor }) => {
      const page = await env.NOTES.list({
        prefix: NOTE_PREFIX,
        limit,
        cursor
      }).catch(() => null);

      if (page === null) {
        return errorResult(
          "Could not list notes because the notes store is unavailable. Try again in a moment."
        );
      }

      const notes = page.keys.flatMap((key) => {
        const metadata = noteMetadataSchema.safeParse(key.metadata);
        if (!metadata.success) return [];

        return [{
          id: key.name.slice(NOTE_PREFIX.length),
          ...metadata.data
        }];
      });

      const nextCursor = page.list_complete ? undefined : page.cursor;
      const lines = notes.map(
        (note) => `${note.id} [${note.category}] ${note.preview}`
      );
      const summary =
        notes.length === 0
          ? "No notes found."
          : [`Found ${notes.length} note${notes.length === 1 ? "" : "s"}.`, ...lines].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          notes,
          ...(nextCursor ? { nextCursor } : {})
        }
      };
    }
  );

  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Get one note's full text by its ID. Use this when the user asks to read a specific note or after list_notes returns the note's ID. If the ID does not exist, returns a recoverable error that suggests list_notes.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The note ID returned by list_notes or create_note.")
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true }
    },
    async ({ id }) => {
      const raw = await env.NOTES.get(noteKey(id)).catch(() => undefined);

      if (raw === undefined) {
        return errorResult(
          `Could not read note "${id}" because the notes store is unavailable. Try again in a moment.`
        );
      }

      if (raw === null) {
        return errorResult(
          `No note with ID "${id}" exists. Use list_notes to find the right note.`
        );
      }

      let note: z.infer<typeof noteSchema>;

      try {
        const parsed = noteSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          return errorResult(
            `Note "${id}" is stored in an unexpected format. Use list_notes to find another note.`
          );
        }
        note = parsed.data;
      } catch {
        return errorResult(
          `Note "${id}" could not be read. Use list_notes to find another note.`
        );
      }

      return {
        content: [{
          type: "text",
          text: `[${note.category}] ${note.createdAt}\n${note.text}`
        }],
        structuredContent: note
      };
    }
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Create a new account note from what the user says. Use this when the user asks to save, add, or jot down a note. Returns the new note's ID so it can be read or deleted later.",
      inputSchema: z.object({
        text: z
          .string()
          .min(1)
          .max(4000)
          .describe("The note text to save, in the user's own words."),
        category: noteCategorySchema
          .default("general")
          .describe(
            "The kind of note: sales for customer and deal updates, support for problems and requests, billing for invoices and payments, or general for anything else."
          )
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    async ({ text, category }) => {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const note = { id, text, category, createdAt };

      try {
        await env.NOTES.put(noteKey(id), JSON.stringify(note), {
          metadata: {
            preview: text.slice(0, 140),
            category,
            createdAt
          }
        });
      } catch {
        return errorResult(
          "Could not save the note because the notes store is unavailable. Nothing was saved; try again in a moment."
        );
      }

      mcpHandler.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Created note ${id}.` }],
        structuredContent: note
      };
    }
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently delete one note by its ID. Use this only when the user explicitly asks to delete a note and has confirmed which one. If the ID does not exist, returns a recoverable error that suggests list_notes.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The ID of the note to delete, from list_notes or create_note.")
      }),
      outputSchema: z.object({
        id: z.string(),
        deleted: z.boolean()
      }),
      annotations: { readOnlyHint: false, destructiveHint: true }
    },
    async ({ id }) => {
      const existing = await env.NOTES.get(noteKey(id)).catch(() => undefined);

      if (existing === undefined) {
        return errorResult(
          `Could not check note "${id}" because the notes store is unavailable. Nothing was deleted; try again in a moment.`
        );
      }

      if (existing === null) {
        return errorResult(
          `No note with ID "${id}" exists, so nothing was deleted. Use list_notes to find the right note.`
        );
      }

      try {
        await env.NOTES.delete(noteKey(id));
      } catch {
        return errorResult(
          `Could not delete note "${id}" because the notes store is unavailable. The note may still exist; use list_notes to check before retrying.`
        );
      }

      mcpHandler.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true }
      };
    }
  );

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => ({ resources: await listNoteResources() })
    }),
    {
      title: "Account notes",
      description:
        "Read-only copies of saved notes, one per note://{id} URI. The client lists and reads these; the model uses the list_notes tool instead.",
      mimeType: "text/plain",
      annotations: { audience: ["user"] }
    },
    async (uri, variables) => {
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;

      if (id === undefined) {
        throw new ResourceNotFoundError(uri.href, "The note URI has no ID.");
      }

      const raw = await env.NOTES.get(noteKey(id)).catch(() => undefined);

      if (raw === undefined) {
        throw new Error(
          `Could not read note "${id}" because the notes store is unavailable.`
        );
      }

      if (raw === null) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note with ID "${id}" exists. Use the list_notes tool to find the right note.`
        );
      }

      let note: z.infer<typeof noteSchema> | null = null;

      try {
        const parsed = noteSchema.safeParse(JSON.parse(raw));
        if (parsed.success) note = parsed.data;
      } catch {
        note = null;
      }

      if (note === null) {
        throw new ResourceNotFoundError(
          uri.href,
          `Note "${id}" is stored but could not be read.`
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: note.text
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description:
        "Prepare a summary of saved notes, optionally focused on a category or keyword.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .optional()
          .describe(
            "Optional category (sales, support, billing or general) or keyword to focus the summary on."
          )
      })
    },
    ({ tag }) => {
      const scope = tag ? `the notes tagged or about "${tag}"` : "all saved notes";

      return {
        description: tag
          ? `Summarize the notes about "${tag}".`
          : "Summarize all saved notes.",
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Summarize ${scope}.

Use the notes tools to gather the data, then check what you cite against the resources:
- Call list_notes${tag ? `, passing "${tag}" as category when it is one of sales, support, billing or general` : ""}. If the result is paged, keep listing until you have the notes you need.
- Read each note you plan to cite with get_note, or by reading its note://{id} resource, before you summarize it.
- Group the summary by category and name the note IDs you used. Keep what the notes say separate from anything you infer.

If no notes match, say so plainly. Do not invent notes, customers, amounts or dates.`
            }
          }
        ]
      };
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(createMcpServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }

    return mcpHandler(request, env, ctx);
  }
} satisfies ExportedHandler<Env>;
