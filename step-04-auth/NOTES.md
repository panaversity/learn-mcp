# Step 04: Adding Authorization with Cloudflare Workers OAuth Provider and D1 - Notes

## Live Server URL
https://learn-mcp-step-04.sas4211.workers.dev

## Summary

This step implements OAuth 2.1 authorization for the MCP server using **Cloudflare's native `@cloudflare/workers-oauth-provider`** with Cloudflare D1 as the database. The server supports multi-tenancy (each user belongs to a company/organization with a role) and protects the `/mcp` endpoint with bearer token validation and proper OAuth discovery metadata.

## Recent Fixes & Improvements

1. **OAuth 2.1 Discovery Endpoints**: Configured robust discovery metadata at `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, and `/mcp` suffix with dynamic request origins.
2. **`WWW-Authenticate` Challenges**: Added `resource_metadata` pointers to unauthorized challenges for seamless client discovery.
3. **Identity Propagation (`ctx.props`)**: Fixed identity mapping by correctly extracting user identity from `ctx.props` delivered by the `OAuthProvider` and mapping it into the MCP context (`authInfo.extra.props`).
4. **End-to-End OAuth Flow Verified**: Tested and verified client registration (`/oauth/register`), authorization (`/authorize`), token exchange (`/oauth/token`), and authenticated MCP tool execution (`/mcp`).

## What Works

### Core Authentication
- **OAuth 2.1 with Cloudflare workers-oauth-provider**: MCP server acts as an OAuth resource server and authorization server
- **Dynamic Client Registration (DCR)**: `/oauth/register` endpoint ✅
- **Authorization Code Flow with PKCE**: `/authorize`, `/oauth/token` endpoints ✅
- **OAuth Discovery Endpoints**: `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` ✅
- **Bearer token validation**: On every `/mcp` request with audience checking ✅
- **User Identity Context**: Correctly propagates `test-user` and tenant info into tool executions via `ctx.props` ✅

### Multi-Tenancy
- **Organization plugin**: Every user belongs to a company with a role (`member` or `admin`) ✅
- **Org-scoped notes**: Keys prefixed as `org:<orgId>:user:<userId>:note:<noteId>` ✅
- **Per-request role check**: Role looked up from verified token on every call ✅

### Tools
| Tool | Description | Access |
|------|-------------|--------|
| `list_notes` | List notes for your company | All users |
| `get_note` | Get a single note | All users |
| `create_note` | Create a new note | All users |
| `delete_note` | Delete a note | All users |
| `list_company_members` | List company members | **Admin only** (403 for members) |

### Resources & Prompts
- Notes as resources at `note://{id}`
- `summarize_notes` prompt with optional tag filtering

### Infrastructure
- **KV namespace**: `learn-mcp-step-04` (ID: `29a7cb9afcb94aaab06572b91973417c`) - used for both notes and OAuth state
- **D1 database**: `learn-mcp-step-04-auth` (ID: `676c211f-e1b9-4b32-a520-c108dfa85e96`) - users, sessions, OAuth clients, tokens
- **Worker**: `learn-mcp-step-04` deployed to `https://learn-mcp-step-04.sas4211.workers.dev`

## Tests
- ✅ Typecheck passes
- ✅ End-to-end OAuth flow verified (Register → Authorize → Token Exchange → Authenticated MCP tool call)
