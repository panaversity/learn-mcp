# Step 00: Readiness Check — My Notes

## Tool Versions

- Node.js: v26.0.0
- npm: 11.13.0
- git: 2.53.0
- wrangler: 4.170.0

## Seven Checks

| Check | Passed? | What I read / Did |
|-------|---------|-------------------|
| 1. Git and GitHub | Yes | Forked, cloned, committed NOTES.md, tagged `step-00-done`, pushed to my fork |
| 2. The terminal | Yes | Ran `node`, `npm`, `git`, `npx wrangler` version checks. Tested environment variable: set `STOCKROOM_ENV=dev`, read it, opened new terminal and saw it was blank because environment variables only live in the session where they were set |
| 3. Reading TypeScript | Yes | Read the `checkStock` function. Learned that Zod `.int()` rejects 2.5, `await` waits for the `fetch` promise, and a 404 returns `{ ok: false, message: "Stock service answered 404" }` |
| 4. HTTP, JSON and APIs | Yes | Ran `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp`. Status code 200, content-type `application/json`, default_branch `main`. A missing repo would give 404 |
| 5. SQL basics | Yes | Predicted the query result: only `Karachi Foods | 500` because `WHERE total > 100` removes order 12, so Lahore Traders has no rows left |
| 6. Keeping secrets safe | Yes | Found `.dev.vars` in `.gitignore`. Locally keys come from `.dev.vars`, in production from `wrangler secret put`. If a real key is pushed, rotate it first (make a new key, revoke the old one) |
| 7. Claude project | Yes | Created a Claude project with my local `learn-mcp` folder and my GitHub fork, added instructions to never commit or push, installed the `mcp-server-dev` skill, and tested a thread where Claude proposed a plan before acting |

## Reflection

- **What I learned:** I learned how to fork and clone a repo, how to commit and tag using git commands, what environment variables are and why they disappear in a new terminal, how to read a TypeScript function with Zod validation, how to use `curl.exe` on Windows to inspect an HTTP response, how SQL `JOIN` and `WHERE` work together, and why secrets must be rotated first if leaked.
- **What was hard and how I got past it:** The hardest parts were the TypeScript function (I did not get the exact return values at first)  I got past them by reading the book sections and asking my mentor to explain step by step.
- **What I will learn next on my own:** I will learn how to set up a Claude project so Claude never commits or pushes, and then start Step 01 to build my first remote MCP server on Cloudflare.