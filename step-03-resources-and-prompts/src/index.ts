// Notes + Resources + Prompts MCP server for step 03-resources-and-prompts
// Uses Cloudflare's createMcpHandler with MCP SDK v2
// Features from step 02: notes tools (list_notes, get_note, create_note, delete_note)
// Adds: notes as resources (note://{id}) and a summarize_notes prompt
// Notes stored in Workers KV (NOTES binding), not in Worker memory
// Server is stateless - factory builds fresh McpServer per request
// Sends listChanged notifications when notes list changes

import { createMcpHandler, McpServer, fromJsonSchema } from '@modelcontextprotocol/server'
import { z } from 'zod'

// KV key prefix for notes
const NOTE_PREFIX = 'note:'

function createServer(env: any) {
  const server = new McpServer({
    name: 'learn-mcp-step-03',
    version: '2026-07-28',
  })

  // =====================================================
  // TOOLS (from step 02)
  // =====================================================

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
    const notify = _ctx.notify;
    const limit = args.limit || 20
    const cursor = args.cursor as string | undefined

    const listOptions: Record<string, any> = { prefix: NOTE_PREFIX, limit: limit + 1 }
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
    const notify = _ctx.notify;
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

    // Send listChanged notification so clients listening on subscriptions/listen
    // know the resource list has changed
    notify?.listChanged?.()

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
    const notify = _ctx.notify;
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

    // Send listChanged notification so clients listening on subscriptions/listen
    // know the resource list has changed
    notify?.listChanged?.()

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

  // =====================================================
  // RESOURCES (step 03 addition)
  // =====================================================

  // Each note is published as a resource at note://{id}
  // The handler returns the note's content when read
  server.registerResource(
    'note',
    'note://{id}',
    {
      title: 'Note',
      description: 'User note',
      mimeType: 'text/plain; charset=utf-8',
    },
    async (uri: any, _extra: any) => {
      const uriStr = uri.href || uri.toString()
      const match = uriStr.match(/^note:\/\/(.+)$/)
      if (!match) return { contents: [{ uri: uriStr, text: `Invalid resource URI: ${uriStr}` }] }
      const noteId = match[1]
      const key = `${NOTE_PREFIX}${noteId}`
      const noteData = await env.NOTES.get(key, { type: 'json' })
      if (!noteData) return { contents: [{ uri: uriStr, text: `Note not found: ${noteId}` }] }
      return { contents: [{ uri: uriStr, text: `Note: ${noteData.title}\n\n${noteData.content}`, mimeType: 'text/plain; charset=utf-8' }] }
    }
  )

  // =====================================================
  // PROMPTS (step 03 addition)
  // =====================================================

  // summarize_notes: a prompt that summarizes notes, optionally filtered by tag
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
    async (args: { tag?: string }, _ctx: any) => {
      const tag = args?.tag
      const env = _ctx.env

      // Fetch all notes from KV
      const kvList = await env.NOTES.list({ prefix: NOTE_PREFIX, limit: 200 })
      const keys = kvList.keys

      const notes = []
      for (const key of keys) {
        const noteData = await env.NOTES.get(key.name, { type: 'json' })
        if (noteData && (!tag || noteData.tags?.includes(tag))) {
          notes.push(noteData)
        }
      }

      // Build a simple summary: count and basic info
      const tagFilter = tag ? ` (filtered by tag: ${tag})` : ''
      const noteCount = notes.length

      // Build summary text
      if (noteCount === 0) {
        return { messages: [{ role: 'user', content: { type: 'text', text: `You have no notes${tagFilter}. Use create_note to add some.` } }] }
      }
      const summaryLines = [`You have ${noteCount} note(s)${tagFilter}:`, ...notes.map(n => `- "${n.title}" (${n.id.substring(0, 8)}...)`), '', 'Use get_note with the note ID to read any note in full.']
      return { messages: [{ role: 'user', content: { type: 'text', text: summaryLines.join('\n') } }] }
    }
  )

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
        issuer: "https://learn-mcp-step-03.sas4211.workers.dev",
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
        resource: "https://learn-mcp-step-03.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-03.sas4211.workers.dev"],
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
        // (NOTES binding is available via env in createServer)
        authInfo: {
          userId: 'validated',
          organizationId: 'personal',
          role: 'member'
        }
      })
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