# Step 17 evals

30 realistic prompts (`prompts.json`, 15 sales manager + 15 staff) against a **staging** MCP server,
scored by `npm run evals` (`evals/run-evals.mjs`). Two modes:

- **(a) choice-only** — read tool definitions from a staging server's `tools/list` (JSON-RPC; **no execution**),
  ask the Claude API which tool + arguments it would pick, score tool + arguments + widget. Nothing is run on the server.
- **(b) read-only run** — attach the staging server via the Claude API **MCP connector**, restricted to read-only
  tools (`readOnlyHint`), run each prompt briefly, score tool use and assert no write tool was called. The connector
  only accepts **`https://`** server URLs, so this mode needs a deployed staging server or a tunnel in front of
  `wrangler dev`; mode (b) is skipped (with a clear message) when `STAGING_MCP_URL` is `http://`.

## Requirements / honesty

- **`ANTHROPIC_API_KEY` in `.dev.vars`** (project root; git-ignored; see `.dev.vars.example`) or the environment.
- A reachable staging server: `STAGING_MCP_URL` (default `http://127.0.0.1:8787/mcp` for mode (a); mode (b) needs
  an `https://` URL); `STAGING_MCP_TOKEN` if auth.
- Model: `ANTHROPIC_MODEL` (default `claude-sonnet-4-5`; verify the id against current Anthropic docs).
- **Cannot run automated Claude-API evals in this environment (no Anthropic key).** The harness + prompt set are
  complete; **results are not yet run** — no numbers are fabricated. Without a key the script exits 1.
- Mode (b)'s MCP-connector request shape was checked against the current Anthropic docs (the allowlist is
  `default_config.enabled: false` + per-tool `configs`, not an `allowed_tools` field). It has still not been
  executed here because there is no Anthropic key; treat the first real run as a smoke test.
- Output: `evals/results/RESULTS.md` + `results.json` + `choice-only.json` + `readonly-run.json`.
- **No write tools in mode (b).** Only `readOnlyHint: true` tools are allowed; read-only `create_order`-free runs.
  Choice-only mode (a) never executes anything.
