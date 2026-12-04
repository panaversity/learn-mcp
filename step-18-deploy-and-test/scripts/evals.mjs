#!/usr/bin/env node
// Runs the eval set in evals/prompts.json against the Claude API with this
// server attached through the MCP connector. Needs ANTHROPIC_API_KEY and
// MCP_SERVER_URL in the environment (or in a shell that loads .dev.vars).
//
// It answers one question: did the model pick the tool we designed for this
// request? Tool choice is the cheapest thing to measure on every release, and a
// drop in it is what a prompt change, a renamed tool or a broken auth flow looks
// like from the outside. Writes evals/results.json, which `npm run eval:gate`
// (and CI, before a production deploy) reads.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const apiKey = process.env.ANTHROPIC_API_KEY;
const serverUrl = process.env.MCP_SERVER_URL;
if (!apiKey || !serverUrl) {
  console.error("Set ANTHROPIC_API_KEY and MCP_SERVER_URL (your /mcp URL).");
  process.exit(1);
}

// Override with EVAL_MODEL when a newer model is available to your account.
const model = process.env.EVAL_MODEL ?? "claude-sonnet-4-5";

// /mcp is closed to anonymous callers (step 16), so an eval run needs a real
// access token. Mint one by signing in to the server in a browser and copying
// the token from the session, then keep it in MCP_AUTH_TOKEN (a GitHub secret in
// CI, never in the repository). Without one, every request gets a 401 and the
// run fails loudly instead of pretending the tools were wrong.
const authToken = process.env.MCP_AUTH_TOKEN;

const prompts = JSON.parse(readFileSync(join(root, "evals", "prompts.json"), "utf8")).prompts;

// The API returns tool calls as `mcp_tool_use` blocks (the MCP connector runs
// the tool and feeds the result back). Older shapes use `tool_use`, so accept
// both rather than silently scoring every prompt as a failure.
function findToolCall(content) {
  if (!Array.isArray(content)) return null;
  const call = content.find((c) => c.type === "mcp_tool_use" || c.type === "tool_use");
  return call ? call.name : null;
}

// A widget arrives as a ui:// resource in a tool result. Match the widget name
// from its uri, for example ui://sales-chart.
function findWidget(content) {
  const text = JSON.stringify(content ?? "");
  const match = text.match(/ui:\/\/([a-z0-9-]+)/i);
  return match ? match[1] : null;
}

const results = [];
for (const p of prompts) {
  process.stdout.write(`Running ${p.id}... `);
  let calledTool = null;
  let calledWidget = null;
  let error = null;
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "mcp-client-2025-04-04",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 512,
        mcp_servers: [
          {
            type: "url",
            url: serverUrl,
            name: "stockroom",
            ...(authToken ? { authorization_token: authToken } : {}),
          },
        ],
        messages: [{ role: "user", content: p.prompt }],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      error = json?.error?.message ?? `HTTP ${res.status}`;
    } else {
      calledTool = findToolCall(json.content);
      calledWidget = findWidget(json.content);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const toolPass = calledTool === p.expectedTool;
  results.push({
    id: p.id,
    prompt: p.prompt,
    expectedTool: p.expectedTool,
    expectedWidget: p.expectedWidget ?? null,
    calledTool,
    calledWidget,
    widgetPass: p.expectedWidget ? calledWidget === p.expectedWidget : null,
    toolPass,
    error,
  });
  if (error) console.log(`FAIL (${error})`);
  else console.log(toolPass ? "PASS" : `FAIL (got ${calledTool ?? "no tool"})`);
}

const passed = results.filter((r) => r.toolPass).length;
const rate = results.length ? passed / results.length : 0;
console.log(`\n${passed}/${results.length} passed (${(rate * 100).toFixed(0)}%)`);

writeFileSync(
  join(root, "evals", "results.json"),
  JSON.stringify({ ranAt: new Date().toISOString(), serverUrl, model, passed, total: results.length, passRate: rate, results }, null, 2),
);
console.log("Wrote evals/results.json");
