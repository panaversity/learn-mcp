import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { saveNote, loadNote, deleteNote, listNoteKeys, type Note } from "./notes";

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
});

// Loads every note, newest first. Used by the list_notes tool and the resource list.
async function loadAllNotes(kv: KVNamespace): Promise<Note[]> {
  const ids = await listNoteKeys(kv);
  const loaded = await Promise.all(ids.map((id) => loadNote(kv, id)));
  return loaded
    .filter((n): n is Note => n !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// A new server for every request. It gets the KV binding as an argument, so no request data lives in module scope.
// notifyResourcesChanged tells clients with an open subscriptions/listen stream that the resource list changed.
function buildServer(kv: KVNamespace, notifyResourcesChanged: () => void): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks to greet, welcome or say hi to someone. It does not tell the time.",
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe("The name of the person to greet, for example Asma"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time. Use this when the user asks what time or date it is, in any city or time zone. Optionally pass an IANA timezone such as Asia/Karachi; the default is UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA time zone name, for example Asia/Karachi or Europe/London. Defaults to UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), time: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        const output = { timezone: tz, time };
        return {
          content: [{ type: "text", text: `${time} (${tz})` }],
          structuredContent: output,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${tz}" is not a valid IANA time zone. Try a name like Asia/Karachi, Europe/London or America/New_York.`,
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List the saved account notes, newest first, with their IDs, text and dates. Use this when the user asks to see, show or find their notes, or to look up a note ID before calling get_note or delete_note.",
      inputSchema: z.object({}),
      outputSchema: z.object({ count: z.number(), notes: z.array(noteSchema) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const notes = await loadAllNotes(kv);
      const output = { count: notes.length, notes };
      return {
        content: [{ type: "text", text: `Found ${notes.length} note(s).` }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one note",
      description:
        "Get the full text of one note by its ID. Use this when the user asks for a specific note and you already have its ID from list_notes.",
      inputSchema: z.object({
        id: z.string().min(1).max(64).describe("The note ID, as returned by list_notes or create_note"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await loadNote(kv, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note has the ID "${id}". Call list_notes to find the correct ID, then try again.`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `${note.text} (${note.createdAt})` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new account note with the given text, for example a call summary or a follow-up reminder. Use this when the user asks to write down, save, add or remember something as a note.",
      inputSchema: z.object({
        text: z.string().min(1).max(500).describe("The note text, up to 500 characters"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ text }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        text,
        createdAt: new Date().toISOString(),
      };
      await saveNote(kv, note);
      notifyResourcesChanged();
      return {
        content: [{ type: "text", text: `Saved note ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its ID. Use this only when the user clearly asks to delete or remove a note, and use list_notes or get_note first if the ID is not known.",
      inputSchema: z.object({
        id: z.string().min(1).max(64).describe("The ID of the note to delete"),
      }),
      outputSchema: z.object({ deleted: z.boolean(), id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      const existing = await loadNote(kv, id);
      if (!existing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note has the ID "${id}", so nothing was deleted. Call list_notes to check the ID.`,
            },
          ],
        };
      }
      await deleteNote(kv, id);
      notifyResourcesChanged();
      const output = { deleted: true, id };
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: output,
      };
    },
  );

  // Resources: every note is readable at note://<id>. The host app or the user chooses to attach one.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await loadAllNotes(kv);
        return {
          resources: notes.map((n) => ({
            uri: `note://${n.id}`,
            name: `Note ${n.id.slice(0, 8)}`,
            description: n.text.slice(0, 80),
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "The full text of one account note, addressed by its ID.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = variables.id;
      const id = Array.isArray(raw) ? raw[0] : raw;
      const note = id ? await loadNote(kv, id) : null;
      if (!note) {
        throw new Error(`No note has the ID "${id}".`);
      }
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: `${note.text}\n\nCreated: ${note.createdAt}` }],
      };
    },
  );

  // Prompt: a ready-made message the user picks. It only builds a message; it does nothing by itself.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a short summary of the saved account notes, optionally only those that mention a tag.",
      argsSchema: z.object({
        tag: z.string().max(50).optional().describe("Optional word or tag. Only notes that mention it are summarized."),
      }),
    },
    ({ tag }) => {
      const scope = tag
        ? `Only include notes that mention "${tag}".`
        : "Include all notes.";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                "Please summarize my account notes. First call the list_notes tool " +
                "(or read the note:// resources I attached) to get the notes. " +
                `${scope} ` +
                "Give a short bullet summary, newest first, and mention if there are no notes.",
            },
          },
        ],
      };
    },
  );

  return server;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      // The notifier only reaches clients with an open subscriptions/listen stream on this same handler.
      let notifier: { resourcesChanged(): void } | undefined;
      const notifyResourcesChanged = () => {
        try {
          notifier?.resourcesChanged();
        } catch {
          // A failed notification must never break the tool call that triggered it.
        }
      };
      const handler = createMcpHandler(() => buildServer(env.NOTES, notifyResourcesChanged), { route: "/mcp" });
      notifier = handler.notify;
      return handler(request, env, ctx);
    }
    if (url.pathname === "/") {
      return new Response("learn-mcp-step-03 is running. The MCP endpoint is /mcp.", { status: 200 });
    }
    // Everything else must be a real 404. Answering 200 on paths like /.well-known/oauth-*
    // makes clients think this server has a sign-in service and try to register with it.
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;