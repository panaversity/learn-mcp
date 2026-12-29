// Notes + Resources + Prompts MCP server for step 04-auth
// Uses Cloudflare's createMcpHandler with MCP SDK v2
// Features: notes tools (list_notes, get_note, create_note, delete_note)
// Adds: notes as resources (note://{id}) and summarize_notes prompt
// Notes stored in Workers KV (NOTES binding), not in Worker memory
// Server is stateless - factory builds fresh McpServer per request
// Sends listChanged notifications when notes list changes
// MCP auth: Cloudflare workers-oauth-provider with D1 for user/session storage
// Multi-tenancy: every user belongs to a company (tenant) with a role
// D1: Cloudflare D1 for user/session storage

import { McpServer } from "@modelcontextprotocol/server";
import { OAuthProvider, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, fromJsonSchema } from "@modelcontextprotocol/server";
import { z } from "zod";

// OAuth identity helper
function getIdentityFromCtx(extra: any, env: any) {
  const props = extra?.authInfo?.extra?.props || {};
  return {
    userId: props.userId || props.sub || env.USER_ID || "unknown",
    orgId: props.organizationId || env.ORG_ID || "personal",
  };
}

// Ensure default test user exists in D1 database
async function ensureUserExists(env: any) {
  if (!env.AUTH_DB) return;
  try {
    const existing = await env.AUTH_DB.prepare("SELECT id FROM users WHERE id = ?").bind("test-user").first();
    if (!existing) {
      await env.AUTH_DB.prepare(
        "INSERT INTO users (id, email, name, role, organization_id, password_hash) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind("test-user", "test@example.com", "Test User", "member", "org_001", "demo123").run();
    }
  } catch (err) {
    console.warn("Error ensuring user exists:", err);
  }
}

// Type for AUTH_DB environment binding
interface AuthEnv {
  AUTH_DB: any;
  OAUTH_KV: any;
  OAUTH_SECRET: string;
  NEON_DB_URL?: string;
  NOTES?: any;
}

// KV key prefix for notes
const NOTE_PREFIX = 'org:USER:note:';

function createServer(env: any) {
  const server = new McpServer({
    name: 'learn-mcp-step-04',
    version: '2026-07-28',
  })

  // list_notes
  server.registerTool(
    'list_notes',
    {
      title: 'List Notes',
      description: 'List all notes for your company',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Maximum number of notes to return (1-100)', minimum: 1, maximum: 100, default: 20 },
          cursor: { type: 'string', description: 'Pagination cursor from a previous call' },
        },
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any, extra: any) => {
      const limit = args.limit || 20
      const cursor = args.cursor
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const prefixedPrefix = `org:${orgId}:user:${userId}:note:`
      const listOptions = { prefix: prefixedPrefix, limit: limit + 1, cursor: cursor }
      const kvList = await env.NOTES.list(listOptions)
      const keys = kvList.keys
      const notes = []
      let nextCursor = undefined
      for (let i = 0; i < Math.min(keys.length, limit); i++) {
        const key = keys[i].name
        const noteData = await env.NOTES.get(key, { type: 'json' })
        if (noteData) notes.push({ id: noteData.id, title: noteData.title, createdAt: noteData.createdAt })
      }
      if (keys.length > limit) nextCursor = kvList.cursor
      return { content: [{ type: 'text', text: notes.length === 0 ? 'No notes found.' : `Found ${notes.length} note(s):\n${notes.map(n => `- ${n.id}: ${n.title} (${n.createdAt})`).join('\n')}` }], structuredContent: { notes, nextCursor } }
    }
  )

  // get_note
  server.registerTool(
    'get_note',
    {
      title: 'Get Note',
      description: 'Get a single note by ID',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The note ID to retrieve', minLength: 1, maxLength: 64 },
        },
        required: ['id']
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any, extra: any) => {
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const key = `org:${orgId}:user:${userId}:note:${args.id}`
      const noteData = await env.NOTES.get(key, { type: 'json' })
      if (!noteData) return { content: [{ type: 'text', text: `Note not found: ${args.id}` }], isError: true }
      return { content: [{ type: 'text', text: `Note: ${noteData.title}\n\n${noteData.content}` }], structuredContent: noteData }
    }
  )

  // create_note
  server.registerTool(
    'create_note',
    {
      title: 'Create Note',
      description: 'Create a new note',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Title of the note', minLength: 1, maxLength: 128 },
          content: { type: 'string', description: 'Content of the note', minLength: 1, maxLength: 10000 },
          tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 32 }, description: 'Optional tags for the note', maxItems: 10, default: [] },
        },
        required: ['title', 'content']
      }),
      annotations: { destructiveHint: false },
    },
    async (args: any, extra: any) => {
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const noteData = { id, title: args.title, content: args.content, tags: args.tags || [], createdAt: now, updatedAt: now }
      const key = `org:${orgId}:user:${userId}:note:${id}`
      await env.NOTES.put(key, JSON.stringify(noteData))
      extra?.notify?.listChanged?.()
      return { content: [{ type: 'text', text: `Created note "${args.title}" with ID: ${id}` }], structuredContent: noteData }
    }
  )

  // delete_note
  server.registerTool(
    'delete_note',
    {
      title: 'Delete Note',
      description: 'Delete a note by ID',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The note ID to delete', minLength: 1, maxLength: 64 },
        },
        required: ['id']
      }),
      annotations: { destructiveHint: true },
    },
    async (args: any, extra: any) => {
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const key = `org:${orgId}:user:${userId}:note:${args.id}`
      const noteData = await env.NOTES.get(key, { type: 'json' })
      if (!noteData) return { content: [{ type: 'text', text: `Note not found: ${args.id}` }], isError: true }
      await env.NOTES.delete(key)
      extra?.notify?.listChanged?.()
      return { content: [{ type: 'text', text: `Deleted note: ${noteData.title} (${args.id})` }], structuredContent: { deleted: true, id: args.id } }
    }
  )

  // list_company_members (admin-only)
  server.registerTool(
    'list_company_members',
    {
      title: 'List Company Members',
      description: 'Admin-only: list company members',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {},
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any, extra: any) => {
      const auth = (extra as any)?.props;
      const userRole = auth?.role || env.USER_ROLE || "member"
      if (userRole !== "admin") return { content: [{ type: 'text', text: `Forbidden: Only admins can list company members. Role: ${userRole}.` }], isError: true }
      return { content: [{ type: 'text', text: `Company members: 0` }], structuredContent: { members: [], admin: true } }
    }
  )

  // resources - register as resources
  server.registerResource(
    'note',
    'note://{id}',
    {
      title: 'User Note',
      description: 'User notes',
      mimeType: 'text/markdown',
    },
    async (uri: any, extra: any) => {
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const uriStr = uri.href || uri.toString()
      const match = uriStr.match(/^note:\/\/(.+)$/)
      if (!match) return { contents: [{ uri: uriStr, text: `Invalid resource URI: ${uriStr}` }] }
      const noteId = match[1]
      const key = `org:${orgId}:user:${userId}:note:${noteId}`
      const noteData = await env.NOTES.get(key, { type: 'json' })
      if (!noteData) return { contents: [{ uri: uriStr, text: `Note not found: ${noteId}` }] }
      return { contents: [{ uri: uriStr, text: `Note: ${noteData.title}\n\n${noteData.content}`, mimeType: 'text/plain' }] }
    }
  )

  // summarize_notes prompt
  server.registerPrompt(
    'summarize_notes',
    {
      title: 'Summarize Notes',
      description: 'Summary of notes, optionally filtered by tag',
      argsSchema: fromJsonSchema({
        type: 'object',
        properties: {
          tag: { type: 'string', description: 'Optional tag to filter notes by' },
        },
      }),
    },
    async (args: any, extra: any) => {
      const tag = args?.tag
      const { userId, orgId } = getIdentityFromCtx(extra, env)
      const prefixedPrefix = `org:${orgId}:user:${userId}:note:`
      const kvList = await env.NOTES.list({ prefix: prefixedPrefix, limit: 200 })
      const keys = kvList.keys
      const notes = []
      for (const key of keys) { const noteData = await env.NOTES.get(key.name, { type: 'json' }); if (noteData && (!tag || noteData.tags?.includes(tag))) notes.push(noteData) }
      const tagFilter = tag ? ` (filtered by tag: ${tag})` : ''
      const noteCount = notes.length
      if (noteCount === 0) return { messages: [{ role: 'user', content: { type: 'text', text: `You have no notes${tagFilter}. Use create_note to add some.` } }] }
      const summaryLines = [`You have ${noteCount} note(s)${tagFilter}:`, ...notes.map(n => `- "${n.title}" (${n.id.substring(0, 8)}...)`), '', 'Use get_note with the note ID to read any note in full.']
      return { messages: [{ role: 'user', content: { type: 'text', text: summaryLines.join('\n') } }] }
    }
  )

  return server
}

// Export the fetch handler
export default {
  async fetch(request: Request, env: any, ctx: any) {
    const mcpHandler = createMcpHandler(() => createServer(env));
    const oauthProvider = new OAuthProvider({
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      resourceMetadata: {
        resource: "https://learn-mcp-step-04.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-04.sas4211.workers.dev"],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:read", "mcp:write"],
      },
      apiRoute: "/mcp",
      apiHandler: {
        fetch: async (req: Request, envBinding: any, context: any) => {
          return mcpHandler.fetch(req, {
            authInfo: {
              token: 'validated',
              clientId: 'mcp-client',
              scopes: ['mcp:read', 'mcp:write'],
              extra: { props: context?.props || {} }
            }
          });
        }
      },
      defaultHandler: {
        fetch: async (req: Request, envBinding: any, context: any) => {
          const url = new URL(req.url);
          const pathname = url.pathname;
          const ORIGIN = url.origin;

          // Serve OAuth 2.1 Authorization Server Metadata (RFC 8414)
          if (pathname === "/.well-known/oauth-authorization-server") {
            return new Response(JSON.stringify({
              issuer: ORIGIN,
              authorization_endpoint: `${ORIGIN}/authorize`,
              token_endpoint: `${ORIGIN}/oauth/token`,
              registration_endpoint: `${ORIGIN}/oauth/register`,
              response_types_supported: ["code"],
              grant_types_supported: ["authorization_code", "refresh_token"],
              code_challenge_methods_supported: ["S256"],
              client_id_metadata_document_supported: true,
              token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"]
            }), { headers: { "Content-Type": "application/json" } });
          }

          // Serve OAuth 2.1 Protected Resource Metadata (RFC 9728)
          if (pathname === "/.well-known/oauth-protected-resource" ||
              pathname === "/.well-known/oauth-protected-resource/mcp") {
            return new Response(JSON.stringify({
              resource: `${ORIGIN}/mcp`,
              authorization_servers: [ORIGIN],
              bearer_methods_supported: ["header"],
              scopes_supported: ["mcp:read", "mcp:write"]
            }), { headers: { "Content-Type": "application/json" } });
          }

          // Handle /authorize - auto-approve for demo
          if (pathname === "/authorize") {
            if (req.method === "GET") {
              try {
                const options = {
                  authorizeEndpoint: "/authorize",
                  tokenEndpoint: "/oauth/token",
                  clientRegistrationEndpoint: "/oauth/register",
                  apiRoute: "/mcp",
                  apiHandler: { fetch: async () => new Response() },
                  resourceMetadata: {
                    resource: "https://learn-mcp-step-04.sas4211.workers.dev/mcp",
                    authorization_servers: ["https://learn-mcp-step-04.sas4211.workers.dev"],
                    bearer_methods_supported: ["header"],
                    scopes_supported: ["mcp:read", "mcp:write"],
                  },
                  defaultHandler: { fetch: async () => new Response() },
                };
                const oauthApi = getOAuthApi(options, envBinding);
                await ensureUserExists(envBinding);
                const authRequest = await oauthApi.parseAuthRequest(req);
                const { redirectTo } = await oauthApi.completeAuthorization({
                  request: authRequest,
                  userId: "test-user",
                  metadata: { label: "Approved" },
                  scope: authRequest.scope,
                  props: {
                    userId: "test-user",
                    organizationId: "org_001",
                    role: "member"
                  }
                });

                return Response.redirect(redirectTo, 302);
              } catch (e: any) {
                return new Response(`Authorize error: ${e?.message || e}\nStack: ${e?.stack || 'none'}`, { status: 400 });
              }
            }
            return new Response("Method Not Allowed", { status: 405 });
          }

          return new Response("Not Found", { status: 404 });
        }
      },
    });

    return oauthProvider.fetch(request, env, ctx);
  }
};
