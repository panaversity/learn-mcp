import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignInPage } from "./auth/pages.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerNoteResources } from "./notes-resource.js";
import { registerSummarizeNotesPrompt } from "./summarize-notes.js";
import { CreateNoteInput, DeleteNoteInput, DeleteNoteOutput, GetNoteInput, ListNotesInput, ListNotesOutput, NoteOutput, type Note } from "./notes.js";
import { deleteNote, getNotesKv, listNotes, readNote, writeNote } from "./notes-kv.js";

const SERVER_INFO = { name: "stockroom-inventory-step-04", version: "0.0.0" } as const;
const ROUTE = "/mcp";
function toolError(code: string, message: string) { return { content: [{ type: "text" as const, text: `${code}: ${message}` }], isError: true }; }

function makeServer(notifyResourcesChanged: () => void, authInfo: Parameters<typeof callerFrom>[0], authDb: D1Database): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: true, subscribe: false }, prompts: { listChanged: false } } });
  const kv = getNotesKv();

  server.registerTool("list_notes", { title: "List notes", description: "List account notes for the verified caller's organization and user only. No company/user IDs are accepted.", inputSchema: ListNotesInput, outputSchema: ListNotesOutput, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, async ({ limit, cursor }) => {
    try { const listed = await listNotes(kv, caller, limit, cursor); return { content: [{ type: "text" as const, text: `Found ${listed.notes.length} note(s).${listed.list_complete ? "" : " More notes are available with next_cursor."}` }], structuredContent: { notes: listed.notes, count: listed.notes.length, next_cursor: listed.next_cursor, list_complete: listed.list_complete } }; }
    catch { return toolError("NOTES_STORAGE_ERROR", "Could not list notes from KV. Retry later."); }
  });

  server.registerTool("get_note", { title: "Get note", description: "Fetch one note in the verified caller's organization + user scope by UUID. No company/user IDs are accepted.", inputSchema: GetNoteInput, outputSchema: NoteOutput, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, async ({ note_id }) => {
    try { const note = await readNote(kv, caller, note_id); if (!note) return toolError("NOTE_NOT_FOUND", `Note ${note_id} was not found. Use list_notes to find valid note_id values.`); return { content: [{ type: "text" as const, text: `Note ${note.note_id}: ${note.title}` }], structuredContent: { note } }; }
    catch { return toolError("NOTES_STORAGE_ERROR", "Could not read note from KV. Retry later."); }
  });

  server.registerTool("create_note", { title: "Create note", description: "Create one note in the verified caller's organization + user scope. No company/user IDs are accepted.", inputSchema: CreateNoteInput, outputSchema: NoteOutput, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } }, async ({ title, content, tags }) => {
    try { const now = new Date().toISOString(); const note: Note = { note_id: crypto.randomUUID(), title, content, tags, created_at: now, updated_at: now }; await writeNote(kv, caller, note); notifyResourcesChanged(); return { content: [{ type: "text" as const, text: `Created note ${note.note_id}: ${note.title}` }], structuredContent: { note } }; }
    catch { return toolError("NOTES_STORAGE_ERROR", "Could not create note in KV. Retry later."); }
  });

  server.registerTool("delete_note", { title: "Delete note", description: "Permanently delete one note in the verified caller's organization + user scope. No company/user IDs are accepted.", inputSchema: DeleteNoteInput, outputSchema: DeleteNoteOutput, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } }, async ({ note_id }) => {
    try { const existing = await readNote(kv, caller, note_id); if (!existing) return toolError("NOTE_NOT_FOUND", `Note ${note_id} was not found.`); await deleteNote(kv, caller, note_id); notifyResourcesChanged(); return { content: [{ type: "text" as const, text: `Deleted note ${note_id}.` }], structuredContent: { deleted: true, note_id } }; }
    catch { return toolError("NOTES_STORAGE_ERROR", "Could not delete note from KV. Retry later."); }
  });

  registerNoteResources(server, kv, caller);
  registerSummarizeNotesPrompt(server);
  registerListCompanyMembers(server, authDb, caller);
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const authDb = request ? authDbForRequest.get(request) : undefined;
  if (!authDb) throw new Error("Auth database is required.");
  return makeServer(() => mcp.notify.resourcesChanged(), context, authDb);
}, { route: ROUTE });
const authDbForRequest = new WeakMap<Request, D1Database>();

interface Step04Env extends AuthEnv { NOTES: KVNamespace; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied name/scope/redirect).
async function lookupClientName(env: Step04Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

export default {
  async fetch(request: Request, env: Step04Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Lazy: build Better Auth ONLY for /mcp + auth.handler branches (not frontend pages / 404 / unrelated routes).
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      const auth = createAuth(env, request);
      const protectedMcp = requireMcpAuth(auth, async (mcpRequest, claims) => {
        const caller = await resolveCaller(claims as AccessTokenClaims);
        if (!caller) return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null }, { status: 403 });
        const token = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        authDbForRequest.set(mcpRequest, env.AUTH_DB);
        try { return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) }); }
        finally { authDbForRequest.delete(mcpRequest); }
      }, { resource: `${baseURL}${ROUTE}` });
      return protectedMcp(request);
    }

    const p = url.pathname;

    // Minimal OAuth frontend: serve HTML ONLY for these three GET routes.
    // API/page requests are never mixed: /api/auth/* + /oauth2/* still go to Better Auth.
    if (request.method === "GET" && (p === "/sign-in" || p === "/select-company" || p === "/consent")) {
      const nonce = newNonce();
      const oauthQuery = rawSignedOauthQuery(url); // verbatim signed query; provider verifies server-side
      if (p === "/sign-in") return htmlResponse(renderSignInPage({ oauthQuery, nonce }), nonce);
      if (p === "/select-company") return htmlResponse(renderSelectCompanyPage({ oauthQuery, nonce }), nonce);
      // /consent: read validated context server-side; never trust client scope descriptions / redirect URLs.
      const clientId = url.searchParams.get("client_id") ?? "";
      const scopeParam = url.searchParams.get("scope") ?? "";
      const scopes = scopeParam.split(" ").map((s) => s.trim()).filter((s) => s.length > 0);
      const clientName = await lookupClientName(env, clientId);
      return htmlResponse(renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has("scope") }), nonce);
    }

    // Keep Better Auth API routes intact. Frontend page paths are NOT forwarded to auth.handler.
    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/")) return createAuth(env, request).handler(request);
    return new Response("Not Found", { status: 404 });
  },
};
