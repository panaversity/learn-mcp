# Step 03 evidence (real captured output; nothing fabricated)

Scope: **Step 03 only**. No production CRUD; production KV empty; no secrets; no `.dev.vars`. No `claude.png`/`chatgpt.png` (no genuine Claude/ChatGPT UI screenshot produced). 

**Note:** plain-text logs captured on Windows PowerShell 5.1 / `cmd` may render UTF-8 terminal box-drawing characters as mojibake in some viewers; content (PASS/FAIL, ids, results) is unaffected. JSON files are valid UTF-8 written by Node.

## Quality checks (Step 03 only; see ../NOTES.md)
- `npm-test.txt` — `npm test`, **29 passed (2 files)**.
- `npm-test-verbose.txt` — `npx vitest run --reporter=verbose`, **29 passed**; includes Step 03 resource/prompt + notification tests + Step 02 preservation. Also used for local successful `resources/read` evidence.
- `typecheck.txt` — `npm run typecheck` (`wrangler types && tsc`), **PASS** (strict).
- `wrangler-build.txt` — `npx wrangler build`, **PASS**.
- `wrangler-dry-run.txt` — `npx wrangler deploy --dry-run`, **PASS**, `--dry-run: exiting now.`, `env.NOTES (58dcb5ef66c4447baf17d4d3a9631c0d)`, bundle `1252.80 KiB / gzip 217.86 KiB`, **not deployed**.
- `deployments.txt` — `npx wrangler deployments list`, current version `1e72601d-c06b-46af-ab11-739e69c760a6`.

## Live `/mcp` (read-only; no production CRUD; nothing fabricated)
Endpoint `https://learn-mcp-step-03.faqehanoor022.workers.dev/mcp`. Raw transcripts captured by a read-only Node client.
- `live-transcript.json` — `GET /mcp`→405; `server/discover`; `initialize`(2025-11-25); `tools/list`; `resources/list`→`[]`; `resources/templates/list`→`note://{id}`; `prompts/list`→`summarize_notes`; `prompts/get` (no-arg / no-`arguments` / `tag=sales`); invalid `tag`/extra `-32602`; `resources/read` nonexistent `-32602`; malformed `-32602`; wrong-scheme `-32602`.
- `subscriptions-listen-ack.json` — read-only `subscriptions/listen` `resourcesListChanged` → `200 text/event-stream` + `notifications/subscriptions/acknowledged`. No `notifications/resources/list_changed` (no production note created; KV empty).
- `production-kv-keys.txt` — `npx wrangler kv key list --namespace-id 58dcb5ef66c4447baf17d4d3a9631c0d` → `[]` (production empty).

## Claude Code CLI (genuine; honest limitations)
- `claude-code-mcp-list.txt` — `claude mcp list` → `stockroom-step03 ... (HTTP) - ✔ Connected`. Official `claude mcp add --transport http ... --scope user` used; removed afterward. Claude Code **2.1.332**.
- `claude-code-auth-status.txt` — `claude auth status` → `loggedIn:false`, `authMethod:none`, no API key. 
- `claude-code-not-logged-in.txt` — `claude -p ...` → `Not logged in · Please run /login`. Model-driven discovery not run. **No `claude.png`.**

## Not verified here (honestly marked pending)
- claude.ai / Claude Desktop connector UI + `claude.png`; ChatGPT custom MCP app + `chatgpt.png`. No Claude/ChatGPT UI session in this environment; nothing fabricated. Manual steps in `../NOTES.md`.
- Production `resources/read` **success** on a real note (production KV empty; production CRUD forbidden). Local miniflare successful `resources/read` evidence in `npm-test-verbose.txt`.
- End-to-end `subscriptions/listen` SSE **delivery** of `notifications/resources/list_changed` (stateless Workers I/O isolation; no production note creation; no Claude/ChatGPT listen test). Emission verified via `mcp.notify.resourcesChanged` spy tests; SDK `listenRouter` + `subscriptions/listen` ack verified. No fabricated subscription tests.
- **No `step-03-done` tag** (official requirements not all genuinely fulfilled).
