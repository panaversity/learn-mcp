import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { noteScope, saveNote, loadNote, deleteNote, listNoteKeys, type Note } from "./notes";
import { findOrCreateCompany, isAdminRole, listCompanyMembers } from "./company";
import { runAuthMigrations } from "./migrate";
import { createAuth } from "./auth";
import { signInPage, consentPage } from "./pages";

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
});

// The caller, as the server knows them: the user comes from the verified token, the company and role
// from D1. Nothing here ever comes from a tool argument.
type Caller = { userId: string; orgId: string; role: string };

// Loads this caller's notes, newest first.
async function loadAllNotes(kv: KVNamespace, scope: string): Promise<Note[]> {
  const ids = await listNoteKeys(kv, scope);
  const loaded = await Promise.all(ids.map((id) => loadNote(kv, scope, id)));
  return loaded
    .filter((n): n is Note => n !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// A new server for every request, built for one caller.
function buildServer(kv: KVNamespace, db: D1Database, caller: Caller, notifyResourcesChanged: () => void): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
  const scope = noteScope(caller.orgId, caller.userId);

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
        "List your saved account notes, newest first, with their IDs, text and dates. Use this when the user asks to see, show or find their notes, or to look up a note ID before calling get_note or delete_note.",
      inputSchema: z.object({}),
      outputSchema: z.object({ count: z.number(), notes: z.array(noteSchema) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const notes = await loadAllNotes(kv, scope);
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
        "Get the full text of one of your notes by its ID. Use this when the user asks for a specific note and you already have its ID from list_notes.",
      inputSchema: z.object({
        id: z.string().min(1).max(64).describe("The note ID, as returned by list_notes or create_note"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await loadNote(kv, scope, id);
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
      await saveNote(kv, scope, note);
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
        "Permanently delete one of your notes by its ID. Use this only when the user clearly asks to delete or remove a note, and use list_notes or get_note first if the ID is not known.",
      inputSchema: z.object({
        id: z.string().min(1).max(64).describe("The ID of the note to delete"),
      }),
      outputSchema: z.object({ deleted: z.boolean(), id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      const existing = await loadNote(kv, scope, id);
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
      await deleteNote(kv, scope, id);
      notifyResourcesChanged();
      const output = { deleted: true, id };
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: output,
      };
    },
  );

  // Admin only. The role was read from D1 for this request. A member gets a clear 403-style error.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company with their roles. Only company admins may use this. Use it when an admin asks who is in the company or who has which role.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        count: z.number(),
        members: z.array(z.object({ userId: z.string(), role: z.string(), email: z.string(), name: z.string() })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdminRole(caller.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `403 Forbidden: only company admins can list members. Your role is "${caller.role}". Ask a company admin to do this.`,
            },
          ],
        };
      }
      const members = await listCompanyMembers(db, caller.orgId);
      const output = { count: members.length, members };
      return {
        content: [{ type: "text", text: `Your company has ${members.length} member(s).` }],
        structuredContent: output,
      };
    },
  );

  // Resources: your notes are readable at note://<id>. Only your own notes are listed or readable.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await loadAllNotes(kv, scope);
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
      description: "The full text of one of your account notes, addressed by its ID.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = variables.id;
      const id = Array.isArray(raw) ? raw[0] : raw;
      const note = id ? await loadNote(kv, scope, id) : null;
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
      const scopeText = tag ? `Only include notes that mention "${tag}".` : "Include all notes.";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                "Please summarize my account notes. First call the list_notes tool " +
                "(or read the note:// resources I attached) to get the notes. " +
                `${scopeText} ` +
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

    // Temporary: creates the Better Auth tables in D1. It answers only on localhost.
    if (url.pathname === "/__migrate" && request.method === "POST") {
      return runAuthMigrations(request, env);
    }
    // Pages that Better Auth sends the user to during sign-in.
    if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && url.pathname === "/consent") return consentPage();

    // Better Auth: sign-in, sign-up, OAuth endpoints and the discovery metadata clients look for after a 401.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }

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
      // The factory runs once per request, after the token was verified: it reads the user from the
      // verified token's claims and the company and role from D1.
      const mcpHandler = createMcpHandler(
        async (mcpCtx) => {
          const userId = mcpCtx.authInfo?.extra?.userId;
          if (typeof userId !== "string") throw new Error("No signed-in user on this request.");
          const company = await findOrCreateCompany(env.AUTH_DB, userId);
          return buildServer(env.NOTES, env.AUTH_DB, { userId, ...company }, notifyResourcesChanged);
        },
        { route: "/mcp" },
      );
      notifier = mcpHandler.notify;

      // No valid token: 401 with the discovery header. A wrong audience or an expired token is refused too.
      const protectedHandler = requireMcpAuth(
        createAuth(env),
        (req, claims) => {
          if (typeof claims.sub !== "string") {
            return new Response("Token has no subject", { status: 401 });
          }
          return mcpHandler.fetch(req, {
            authInfo: {
              token: req.headers.get("authorization")?.replace(/^\S+\s+/, "") ?? "",
              clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
              scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
              expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
              extra: { userId: claims.sub },
            },
          });
        },
        { resource: `${env.BETTER_AUTH_URL}/mcp` },
      );
      return protectedHandler(request);
    }

    if (url.pathname === "/") {
      return new Response("learn-mcp-step-04 is running. The MCP endpoint is /mcp.", { status: 200 });
    }
    // Everything else must be a real 404.
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;