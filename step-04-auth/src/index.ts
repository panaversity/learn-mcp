import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { AuthSetupError, type Auth, getAuth } from "./auth";
import { type Identity, IdentityError, isAdmin, resolveIdentity } from "./identity";
import {
  type Note,
  deleteNote,
  getNote,
  listNotes,
  noteUri,
  preview,
  putNote,
} from "./notes";
import { consentPage, homePage, signInPage, welcomePage } from "./pages";

/**
 * Step 04: the same notes server, now behind sign-in.
 *
 * Better Auth runs the OAuth flow for Claude and ChatGPT and keeps users,
 * sessions, clients and companies in D1. Every request to /mcp carries an
 * access token; `requireMcpAuth` verifies it and hands us its claims, and from
 * the claims we look up the user's company and role. Every KV key starts with
 * `org:<orgId>:user:<userId>:`, so one user's notes are invisible to another.
 */

type ServerOptions = {
  auth: Auth;
  identity: Identity;
  kv: KVNamespace;
};

const MAX_MEMBERS = 100;

export function createStockroomServer({ auth, identity, kv }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "stockroom-sales-assistant",
    version: "4.0.0",
  });

  // ---------------------------------------------------------------------------
  // Tools. Every one of them acts only for the signed-in user.
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List your own account notes for Stockroom's customers, newest first, with a short preview of each. Use it first when the user asks what notes exist, or when you need a note's id before reading or deleting it. Every note also has a resource URI (note://<id>) that the user can attach to the chat instead.",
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
      const notes = (await listNotes(kv, identity)).slice(0, limit ?? 10);
      const summary =
        notes.length === 0
          ? `There are no notes for you at ${identity.orgName} yet.`
          : `${notes.length} note${notes.length === 1 ? "" : "s"}: ${notes
              .map((note) => `"${note.title}" (id ${note.id})`)
              .join(", ")}. Call get_note with an id to read one in full.`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          count: notes.length,
          company: identity.orgName,
          notes: notes.map((note) => ({
            id: note.id,
            title: note.title,
            preview: preview(note.body),
            createdAt: note.createdAt,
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
        "Return one of your account notes in full by its id. Use it when the user refers to a specific note, or after list_notes showed the note they mean. The id comes from list_notes or create_note; never invent one.",
      inputSchema: z.object({
        id: z.uuid().describe("The note id exactly as list_notes or create_note returned it."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const note = await getNote(kv, identity, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note of yours has id "${id}". Call list_notes to see the ids you do have, or create_note to add one.`,
            },
          ],
        };
      }

      return {
        content: [
          { type: "text", text: `"${note.title}" (saved ${note.createdAt}): ${note.body}` },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note for the signed-in user and return its id. Use it when the user tells you something worth remembering about a customer, such as a call, a promise or a follow-up date. Notes are private to the user who saved them.",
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ title, body }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: new Date().toISOString(),
      };

      await putNote(kv, identity, note);

      return {
        content: [
          {
            type: "text",
            text: `Saved note "${note.title}" with id ${note.id} for ${identity.userName} at ${identity.orgName}. It is also available as the resource ${noteUri(note.id)}.`,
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
        "Permanently delete one of your own account notes by its id. Use it only when the user clearly asks to remove a specific note, and confirm which note with them first, because the note cannot be restored. Get the id from list_notes.",
      inputSchema: z.object({
        id: z.uuid().describe("The id of the note to delete, exactly as list_notes returned it."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const note = await deleteNote(kv, identity, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Nothing was deleted: no note of yours has id "${id}". Call list_notes to see the ids you do have.`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `Deleted note "${note.title}".` }],
        structuredContent: { deleted: { id: note.id, title: note.title } },
      };
    },
  );

  // The role check in action: admins see who is in their company, members get a
  // clear refusal instead of an empty answer.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in the signed-in user's company and their roles. Only company admins may call it; members get a permission error. Use it when an admin asks who else has access.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: list_company_members is for company admins, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`} of ${identity.orgName}. Ask an admin of your company to run it.`,
            },
          ],
        };
      }

      const ctx = await auth.$context;
      const members = (await ctx.adapter.findMany({
        model: "member",
        where: [{ field: "organizationId", value: identity.orgId }],
        limit: MAX_MEMBERS,
      })) as { userId: string; role: string }[];

      const rows = await Promise.all(
        members.map(async (member) => {
          const user = (await ctx.adapter.findOne({
            model: "user",
            where: [{ field: "id", value: member.userId }],
          })) as { name: string; email: string } | null;

          return {
            name: user?.name ?? "(removed user)",
            email: user?.email ?? "",
            role: member.role,
          };
        }),
      );

      return {
        content: [
          {
            type: "text",
            text: `${identity.orgName} has ${rows.length} member${rows.length === 1 ? "" : "s"}: ${rows
              .map((row) => `${row.name} (${row.role})`)
              .join(", ")}.`,
          },
        ],
        structuredContent: { company: identity.orgName, members: rows },
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Resources: one template per note, listing only the caller's notes.
  // ---------------------------------------------------------------------------

  const notes = new ResourceTemplate(noteUri("{id}"), {
    list: async () => {
      const all = await listNotes(kv, identity);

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
        "One of your saved account notes, as plain text. Attach it to the chat when the user wants the note itself rather than a tool call.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      const note = await getNote(kv, identity, id);
      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note of yours has id "${id}". It may have been deleted; call list_notes for the notes you do have.`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.body}\n\n(saved ${note.createdAt} by ${identity.userName})`,
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Prompt: the person picks it, usually from a menu.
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

const jsonRpcError = (status: number, message: string): Response =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status, headers: { "cache-control": "no-store" } },
  );

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    let auth: Auth;
    try {
      auth = getAuth(env, url.origin);
    } catch (error) {
      if (error instanceof AuthSetupError) return jsonRpcError(500, error.message);
      throw error;
    }

    // The MCP endpoint: a valid token is required before anything else runs.
    if (url.pathname === "/mcp") {
      const baseURL = (env.BETTER_AUTH_URL ?? url.origin).replace(/\/$/, "");

      return requireMcpAuth(
        auth,
        async (mcpRequest: Request, claims: Record<string, unknown>) => {
          let identity: Identity;
          try {
            identity = await resolveIdentity(auth, claims);
          } catch (error) {
            if (error instanceof IdentityError) return jsonRpcError(403, error.message);
            throw error;
          }

          // Built per request, because the tools act for this caller. The
          // server is stateless, so nothing is lost by not sharing one.
          const handler = createMcpHandler(() =>
            createStockroomServer({ auth, identity, kv: env.NOTES }),
          );

          return handler(mcpRequest, env, ctx);
        },
        { resource: `${baseURL}/mcp` },
      )(request);
    }

    // Everything Better Auth serves: sign-in, the OAuth endpoints, the JWKS and
    // the discovery documents MCP clients read.
    if (url.pathname.startsWith("/api/auth") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    if (url.pathname === "/sign-in") return signInPage(auth, request);
    if (url.pathname === "/consent") return consentPage(auth, request);
    if (url.pathname === "/welcome") return welcomePage(auth, request);
    if (url.pathname === "/") return homePage();

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
