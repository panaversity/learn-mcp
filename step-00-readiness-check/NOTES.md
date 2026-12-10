# Step 00 readiness check — NOTES

Checked on **8 December 2026, on Windows PowerShell**.

## Tool versions

- `node --version`: **v24.22.3** (required: current Node 24 LTS, **24.22.1 or later**)
- `npm --version`: **11.19.1**
- `git --version`: **git version 2.51.0.windows.2**
- `npx wrangler --version`: **4.169.0**; recheck on this machine was blocked by insufficient disk space
- Windows: use `curl.exe`, not `curl`
- Environment variable test: `$env:STOCKROOM_ENV = "dev"` then `echo $env:STOCKROOM_ENV` prints `dev`; a new window prints nothing

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | **Passed (adapted)** | Reviewed the `NOTES.md` diff; committed only this file with `step-00: readiness check`; created `step-00-done`; pushed commit and tag; verified them remotely. **GitHub Desktop is not installed**, so Git CLI was used. Required reading checked against book 15.1, 15.2; GitHub Desktop cloning/forking, committing/reviewing, and tag instructions. |
| 2. The terminal | **Passed** | Checked `node`, `npm`, `git`, and Wrangler; Node.js `v24.22.3` meets `24.22.1+`; tested an environment variable; know `cd`, commands, output, errors, and environment variables. Required reading checked against book 12.2, 12.7, 13.1, 13.2, 14.7, field guide F0, and Wrangler installation. |
| 3. Reading TypeScript | **Passed** | Answered all three questions correctly: invalid `quantity: 2.5` returns `{ ok: false, message: "sku and a positive whole quantity are required" }`; `await` waits for `fetch`; HTTP 404 returns `{ ok: false, message: "Stock service answered 404" }`. Required reading checked against book 13.1, 13.3, 13.6, 14.2, 14.4, 14.5, 14.8, 14.9. |
| 4. HTTP, JSON and APIs | **Passed** | Ran `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp`; got `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=utf-8`, `"default_branch": "main"`; missing repo returns `404`; know request/response parts and `Authorization: Bearer`. Required reading checked against book 14.7. |
| 5. SQL basics | **Passed** | Predicted one row `Karachi Foods | 500`; `WHERE o.total > 100` removes order 12 before grouping; `customers.id` is the primary key and `orders.customer_id` its foreign key; reviewed `SELECT`, `WHERE`, `JOIN`, `GROUP BY`. Required reading checked against book 19.2, 19.3. |
| 6. Keeping secrets safe | **Passed** | Checked `.gitignore` lines `.dev.vars`, `.dev.vars.*`, `.env`, `.env.*`, `!.dev.vars.example`, `!.env.example`; local secrets go in `.dev.vars`; production uses `wrangler secret put NEON_URL`; never commit keys; if a real key is pushed, **rotate/revoke it first**, then remove it from history. Required reading checked against book 14.7, 17.8, field guide F0, F1, F6. |
| 7. Working with Claude in a Claude project | **Passed (adapted)** | Read repo `AGENTS.md`/`CLAUDE.md`; checked plan-before-action, permissions, human review, and vendored `build-mcp-server`, `build-mcp-app`, `build-mcpb`; instructions say never commit or push unless explicitly asked. **OpenCode, not Claude project, was used**; Claude project settings were not verified. Required reading checked against book 12.1, 12.3, 12.6, 12.8, 16.1. |

## Reflection

- What I learned: Step 00 checks the tools, safe habits, and reading skills needed before building an MCP server.
- What was hard and how I got past it: Environment checks and correctness details needed careful verification; I checked versions, repo rules, diffs, answers, and remote push/tag state before marking progress.
- What I will learn next on my own: Build, test, and improve the first remote MCP server in Step 01.
