# Step 21 delivery and client evaluation

The `Step 21 delivery` GitHub Actions workflow runs type checks and selected application tests on pushes affecting Step 21. A manual workflow run deploys staging. Selecting `production` also deploys production after staging succeeds. No deployment has been run as part of this change.

## Environment setup

Create the staging and production resources for the Worker names in `cloudflare.config.ts`. Each environment needs its own D1 database, Hyperdrive configuration, KV namespace, queues and business database. Apply the application's migrations and prepare demo records in staging. Configure the runtime bindings required by the Worker before deploying.

In GitHub, create environments named `step-21-staging` and `step-21-production`. Set `D1_AUTH_DB_ID`, `HYPERDRIVE_ID` and `SETTINGS_KV_ID` separately in each environment. The deployment jobs use a self-hosted runner with Node.js 24 and an existing Cloudflare CLI session. Configure the production environment's deployment approval in GitHub if your release process requires it.

Open Actions, select **Step 21 delivery**, then **Run workflow**. Choose `staging` for a staging-only release. Choose `production` to run the checks, deploy staging and then deploy production. Record the resulting `/mcp` URL for each environment in `NOTES.md`.

## Run the client evaluation

1. Connect the staging `/mcp` URL as a custom connector in claude.ai and Claude Desktop, and as a custom MCP server in ChatGPT Plugins. Sign in using the demo company's staff or manager account as specified in [the prompt set](evals/client-prompts.md).
2. Start a fresh conversation for each prompt. Capture the tool sequence from the client's tool details when available, the displayed screen or text, and the outcome. Use disposable demo records for changes and stop before confirming changes you do not want to make.
3. Update the corresponding client column in `NOTES.md`. Under Observations, record the actual tool sequence, screen, outcome and a short explanation for each run. Mark unavailable tool details as unavailable. Distinguish a working text fallback from a rendered screen.
4. Repeat in all three clients. Record any connection or rendering limitations with the client name and version. Keep untested cases marked `Not run`.
