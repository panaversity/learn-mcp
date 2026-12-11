https://learn-mcp-step-04.bashartc14.workers.dev/mcp

## Step 04: OAuth and company-scoped notes

- Deployed Worker: `learn-mcp-step-04`, version `7f29d491-5128-4e91-9003-a4a5571b13d9`.
- Verification: 17 tests passed; `npm run typecheck` passed; the Worker built and deployed successfully.
- Client sign-in: still to verify in claude.ai or Claude Desktop, and ChatGPT.

## Reflection

I learned that OAuth must verify both who signed in and which company the token is for.
The hardest part was tracking down mismatched OAuth test and CIMD URLs; I fixed them and reran the tests and typecheck.
Next I will learn how company invitations work so an employee can join an existing company, then finish testing the connectors.
