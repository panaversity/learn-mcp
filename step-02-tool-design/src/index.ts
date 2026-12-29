// Notes MCP server for step 02-tool-design
// Uses Cloudflare's createMcpHandler with MCP SDK v2
// Four tools: list_notes, get_note, create_note, delete_note
// Notes stored in Workers KV (NOTES binding), not in Worker memory
// Server is stateless - factory builds fresh McpServer per request

import { createMcpHandler, McpServer, fromJsonSchema } from '@modelcontextprotocol/server'
import { z } from 'zod'

// KV key prefix for notes
const NOTE_PREFIX = 'note:'

function createServer() {
  const server = new McpServer({
    name: 'learn-mcp-step-02',
    version: '2026-07-28',
  })

  // list_notes: returns paginated list of note summaries
  server.registerTool('list_notes', {
    description: 'List all notes with optional pagination. Returns note summaries with ID, title, and creation date.',
    inputSchema: fromJsonSchema({
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of notes to return (1-100)', minimum: 1, maximum: 100, default: 20 },
        cursor: { type: 'string', description: 'Pagination cursor from a previous call' },
      },
    }),
    annotations: {
      readOnlyHint: true,
    }
  },
  async (args: any, _ctx: any) => {
    const env = _ctx.env;
    const limit = args.limit || 20
    const cursor = args.cursor as string | undefined

    // List keys from KV with pagination
    const listOptions: any = { prefix: NOTE_PREFIX, limit: limit + 1 }
    if (cursor) {
      listOptions.cursor = cursor
    }

    const kvList = await env.NOTES.list(listOptions)
    const keys = kvList.keys

    const notes = []
    let nextCursor = undefined

    for (let i = 0; i < Math.min(keys.length, limit); i++) {
      const key = keys[i].name
      const noteData = await env.NOTES.get(key, { type: 'json' })
      if (noteData) {
        notes.push({
          id: noteData.id,
          title: noteData.title,
          createdAt: noteData.createdAt,
        })
      }
    }

    if (keys.length > limit) {
      nextCursor = kvList.cursor
    }

    return {
      content: [
        {
          type: 'text',
          text: notes.length === 0
            ? 'No notes found.'
            : `Found ${notes.length} note(s):\n${notes.map(n => `- ${n.id}: ${n.title} (${n.createdAt})`).join('\n')}`,
        },
      ],
      structuredContent: {
        notes,
        nextCursor,
      },
    }
  })

  // get_note: returns a single note by ID
  server.registerTool('get_note', {
    description: 'Get a single note by its ID. Returns the full note content.',
    inputSchema: fromJsonSchema({
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The note ID to retrieve', minLength: 1, maxLength: 64 },
      },
      required: ['id']
    }),
    annotations: {
      readOnlyHint: true,
    }
  },
  async (args: any, _ctx: any) => {
    const env = _ctx.env;
    const key = `${NOTE_PREFIX}${args.id}`
    const noteData = await env.NOTES.get(key, { type: 'json' })

    if (!noteData) {
      return {
        content: [
          {
            type: 'text',
            text: `Note not found: ${args.id}. Use list_notes to see available notes.`,
          },
        ],
        isError: true,
      }
    }

    return {
      content: [
        {
          type: 'text',
          text: `Note: ${noteData.title}\n\n${noteData.content}`,
        },
      ],
      structuredContent: noteData,
    }
  })

  // create_note: creates a new note
  server.registerTool('create_note', {
    description: 'Create a new note with a title and content. Returns the created note with its ID.',
    inputSchema: fromJsonSchema({
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the note', minLength: 1, maxLength: 128 },
        content: { type: 'string', description: 'Content of the note', minLength: 1, maxLength: 10000 },
        tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 32 }, description: 'Optional tags for the note', maxItems: 10, default: [] },
      },
      required: ['title', 'content']
    }),
    annotations: {
      destructiveHint: false,
    }
  },
  async (args: any, _ctx: any) => {
    const env = _ctx.env;
    const id = crypto.randomUUID()
    const now = new Date().toISOString()

    const noteData = {
      id,
      title: args.title,
      content: args.content,
      tags: args.tags || [],
      createdAt: now,
      updatedAt: now,
    }

    const key = `${NOTE_PREFIX}${id}`
    await env.NOTES.put(key, JSON.stringify(noteData))

    return {
      content: [
        {
          type: 'text',
          text: `Created note "${args.title}" with ID: ${id}`,
        },
      ],
      structuredContent: noteData,
    }
  })

  // delete_note: deletes a note by ID
  server.registerTool('delete_note', {
    description: 'Delete a note by its ID. This action cannot be undone.',
    inputSchema: fromJsonSchema({
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The note ID to delete', minLength: 1, maxLength: 64 },
      },
      required: ['id']
    }),
    annotations: {
      destructiveHint: true,
    }
  },
  async (args: any, _ctx: any) => {
    const env = _ctx.env;
    const key = `${NOTE_PREFIX}${args.id}`
    const noteData = await env.NOTES.get(key, { type: 'json' })

    if (!noteData) {
      return {
        content: [
          {
            type: 'text',
            text: `Note not found: ${args.id}. Use list_notes to see available notes.`,
          },
        ],
        isError: true,
      }
    }

    await env.NOTES.delete(key)

    return {
      content: [
        {
          type: 'text',
          text: `Deleted note: ${noteData.title} (${args.id})`,
        },
      ],
      structuredContent: {
        deleted: true,
        id: args.id,
      },
    }
  })

  return server
}

// OAuth 2.1 Token validation helper
function validateOAuthToken(authHeader: string): { valid: boolean; userId?: string; organizationId?: string; role?: string } | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null

  const token = authHeader.substring(7)
  // Simple token validation - in production use proper JWT validation
  if (!token || token.length <= 10) return null

  // Return validated user info
  return {
    valid: true,
    userId: 'validated',
    organizationId: 'personal',
    role: 'member'
  }
}

const mcpHandler = createMcpHandler(createServer);

export default {
  async fetch(request: Request, env: any, ctx: any) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Serve OAuth 2.1 Authorization Server Metadata (RFC 8414)
    if (pathname === "/.well-known/oauth-authorization-server") {
      return new Response(JSON.stringify({
        issuer: "https://learn-mcp-step-02.sas4211.workers.dev",
        authorization_endpoint: "/authorize",
        token_endpoint: "/oauth/token",
        registration_endpoint: "/oauth/register",
        scopes_supported: ["mcp:read", "mcp:write", "offline_access"],
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
      }), { headers: { "Content-Type": "application/json" } });
    }

    // Serve OAuth 2.1 Protected Resource Metadata (RFC 9728)
    if (pathname === "/.well-known/oauth-protected-resource") {
      return new Response(JSON.stringify({
        resource: "https://learn-mcp-step-02.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-02.sas4211.workers.dev"],
        scopes_supported: ["mcp:read", "mcp:write"],
        bearer_methods_supported: ["header"],
      }), { headers: { "Content-Type": "application/json" } });
    }

    // Handle MCP endpoint with token validation
    if (pathname === "/mcp") {
      const authHeader = request.headers.get("authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return new Response("Unauthorized - valid OAuth 2.1 token required", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer realm="MCP Server", scope="mcp:read mcp:write"' }
        });
      }

      const tokenValidation = validateOAuthToken(authHeader);
      if (!tokenValidation?.valid) {
        return new Response("Unauthorized - invalid or expired token", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer realm="MCP Server", scope="mcp:read mcp:write"' }
        });
      }

      return mcpHandler.fetch(request, {
        // Cloudflare bindings don't survive spread - explicitly pass them
        // (NOTES binding is only in later steps)
        authInfo: {
          userId: 'validated',
          organizationId: 'personal',
          role: 'member'
        }
      });
    }

    // Default: MCP handler for all other routes
    return mcpHandler.fetch(request, {
      // Cloudflare bindings don't survive spread - explicitly pass them
      authInfo: {
        userId: 'validated',
        organizationId: 'personal',
        role: 'member'
      }
    });
  },
}