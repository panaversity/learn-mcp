# Live MCP Server

https://learn-mcp-step-04.umerfakih.workers.dev/mcp

## What I built

I built an OAuth-protected remote MCP notes server using TypeScript, Cloudflare Workers and Better Auth.

Users sign in through OAuth. Better Auth stores authentication data in Cloudflare D1. Each user belongs to an organization and has a role.

Notes are stored in Cloudflare KV. The server scopes note access using the authenticated user's organization ID and user ID, so users cannot access another user's notes. The admin-only `list_company_members` tool checks the user's role before allowing access.

## Important design choices

- Better Auth handles OAuth authentication and token verification.
- Cloudflare D1 stores authentication and organization data.
- Cloudflare KV stores notes separately from authentication data.
- Every note operation uses the verified user's identity and organization context.
- The admin-only tool enforces role-based access on the server.

## How to run locally

1. Install dependencies with `npm ci`.
2. Create a local `.dev.vars` file from `.dev.vars.example`.
3. Set the required local secrets in `.dev.vars` without committing that file.
4. Run `npm run dev`.
5. Run `npm test` to execute the test suite.
6. Run `npm run check` and `npm run build` to check types and build the Worker.

## Project defence

Video link: [ADD YOUR PUBLIC DEFENCE VIDEO LINK HERE]

## Reflection

What I learned: I learned how OAuth authentication, verified user identity, organizations and roles work together in a remote MCP server.

What was difficult and how I overcame it: Connecting Better Auth with Cloudflare D1 and fixing OAuth discovery metadata was challenging. I checked the configuration, tested the database migration and verified the deployed endpoints.

What I will learn next: I will continue learning how to build secure, multi-tenant AI applications and connect MCP servers with real-world business workflows.
