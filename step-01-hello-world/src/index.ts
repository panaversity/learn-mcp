// Minimal MCP server for step 01-hello-world
// Uses Cloudflare's createMcpHandler with MCP SDK v2
// Two tools: greet and get_time
// Server is stateless - factory builds fresh McpServer per request

import { createMcpHandler, McpServer, fromJsonSchema } from '@modelcontextprotocol/server'
import { z } from 'zod'

function createServer() {
  const server = new McpServer({
    name: 'learn-mcp-step-01',
    version: '2026-07-28',
  })

  // greet: takes a required name string, returns a friendly greeting
  server.registerTool('greet', {
    description: 'Send a friendly greeting',
    inputSchema: fromJsonSchema({
        type: 'object',
        properties: { name: { type: 'string', description: 'The name to greet' } },
        required: ['name']
    }),
  }, async (args: { name: string }) => {
    const name = args.name
    return {
      content: [
        {
          type: 'text',
          text: `Hello, ${name}! Welcome to the MCP server.`,
        },
      ],
    }
  })

  // get_time: takes an optional IANA timezone, returns the current time
  server.registerTool('get_time', {
    description: 'Get the current time',
    inputSchema: fromJsonSchema({
        type: 'object',
        properties: { timezone: { type: 'string', description: 'IANA timezone name (e.g. "America/New_York")' } }
    }),
  }, async (args: { timezone?: string }) => {
    const timezone = args.timezone
    const date = new Date()
    const tz = timezone || 'UTC'
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(date)
    return {
      content: [
        {
          type: 'text',
          text: `Current time in ${tz}: ${formatted}`,
        },
      ],
    }
  })

  return server
}

// OAuth 2.1 Token validation helper
function validateOAuthToken(authHeader: string): { valid: boolean; userId?: string; organizationId?: string; role?: string } | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null

  const token = authHeader.substring(7)
  // Simple token validation - in production use proper JWT validation
  // Check token format: must be non-empty and reasonably long
  if (!token || token.length <= 10) return null

  // Return validated user info
  return {
    valid: true,
    userId: 'validated',
    organizationId: 'personal',
    role: 'member'
  }
}

export default {
  async fetch(request: Request, env: any, ctx: any) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Serve OAuth 2.1 Authorization Server Metadata (RFC 8414)
    if (pathname === "/.well-known/oauth-authorization-server") {
      return new Response(JSON.stringify({
        issuer: "https://learn-mcp-step-01.sas4211.workers.dev",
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
        resource: "https://learn-mcp-step-01.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-01.sas4211.workers.dev"],
        scopes_supported: ["mcp:read", "mcp:write"],
        bearer_methods_supported: ["header"],
      }), { headers: { "Content-Type": "application/json" } });
    }

    // Handle MCP endpoint with OAuth 2.1 token validation
    if (pathname === "/mcp") {
      const authHeader = request.headers.get("authorization");

      // Check for Bearer token
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return new Response("Unauthorized - valid OAuth 2.1 token required", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer realm="MCP Server", resource_metadata="https://learn-mcp-step-01.sas4211.workers.dev/.well-known/oauth-protected-resource", scope="mcp:read mcp:write"' }
        });
      }

      // Validate the token
      const tokenValidation = validateOAuthToken(authHeader);
      if (!tokenValidation?.valid) {
        return new Response("Unauthorized - invalid or expired token", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer realm="MCP Server", scope="mcp:read mcp:write"' }
        });
      }

      // Pass authInfo to MCP handler
      // Cloudflare bindings don't survive spread - explicitly pass them
      const mcpHandler = createMcpHandler(createServer);
      return mcpHandler.fetch(request, {
        // Explicitly pass bindings (if any in future steps)
        authInfo: {
          userId: tokenValidation.userId!,
          organizationId: tokenValidation.organizationId!,
          role: tokenValidation.role!
        }
      });
    }

    // Default: serve MCP handler for all other routes
    const mcpHandler = createMcpHandler(createServer);
    return mcpHandler.fetch(request, env);
  },
};