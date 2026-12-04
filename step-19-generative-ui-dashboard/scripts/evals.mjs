#!/usr/bin/env node
// Runs the eval sets against the Claude API with this server attached through
// the MCP connector. Needs ANTHROPIC_API_KEY and MCP_SERVER_URL in the
// environment (or in a shell that loads .dev.vars).
//
// It answers one question: did the model pick the tool and the widget we
// designed for this request? Tool choice is the cheapest thing to measure on
// every release, and a drop in it is what a prompt change, a renamed tool or a
// broken auth flow looks like from the outside. Widget choice is the step 19
// addition: for a dashboard server, "it called open_dashboard" is only half the
// answer, so the run records which ui:// screen came back too (best effort: it
// depends on the client returning the resource in the connector result).
//
// Sets: evals/prompts.json (step 17's 30 tool prompts) and evals/intents.json
// (step 19's 20 dashboard prompts, each with an expected widget). Run one set
// with EVAL_SET=prompts or EVAL_SET=intents. Writes evals/results.json, which
// `npm run eval:gate` (and CI, before a production deploy) reads.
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

const SETS = [
  { name: "prompts", file: "prompts.json" },
  { name: "intents", file: "intents.json" },
];
const only = process.env.EVAL_SET;
if (only && !SETS.some((set) => set.name === only)) {
  console.error(`EVAL_SET must be one of ${SETS.map((set) => set.name).join(", ")}.`);
  process.exit(2);
}

const prompts = SETS.filter((set) => !only || set.name === only).flatMap((set) => {
  const file = JSON.parse(readFileSync(join(root, "evals", set.file), "utf8"));
  return file.prompts.map((prompt) => ({ ...prompt, set: set.name }));
});

// The API returns tool calls as `mcp_tool_use` blocks (the MCP connector runs
// the tool and feeds the result back). Older shapes use `tool_use`, so accept
// both rather than silently scoring every prompt as a failure.
function findToolCall(content) {
  if (!Array.isArray(content)) return null;
  const call = content.find((c) => c.type === "mcp_tool_use" || c.type === "tool_use");
  return call ? call.name : null;
}

// A widget arrives as a ui:// resource, for example
// ui://widgets/dashboard.html. The last path segment is the widget's name.
function findWidget(content) {
  const text = JSON.stringify(content ?? "");
  const match = text.match(/ui:\/\/(?:[a-z0-9-]+\/)*([a-z0-9-]+)\.html/i);
  return match ? match[1] : null;
}

const results = [];
for (const p of prompts) {
  process.stdout.write(`Running ${p.set}/${p.id}... `);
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
  const widgetPass = p.expectedWidget ? calledWidget === p.expectedWidget : null;
  results.push({
    id: p.id,
    set: p.set,
    intent: p.intent ?? null,
    prompt: p.prompt,
    expectedTool: p.expectedTool,
    expectedWidget: p.expectedWidget ?? null,
    calledTool,
    calledWidget,
    widgetPass,
    toolPass,
    error,
  });
  if (error) console.log(`FAIL (${error})`);
  else console.log(toolPass ? "PASS" : `FAIL (got ${calledTool ?? "no tool"})`);
}

const passed = results.filter((r) => r.toolPass).length;
const rate = results.length ? passed / results.length : 0;
const widgetChecks = results.filter((r) => r.expectedWidget);
const widgetPassed = widgetChecks.filter((r) => r.widgetPass).length;
const widgetRate = widgetChecks.length ? widgetPassed / widgetChecks.length : null;

console.log(`\n${passed}/${results.length} tools passed (${(rate * 100).toFixed(0)}%)`);
if (widgetRate !== null) {
  console.log(`${widgetPassed}/${widgetChecks.length} widgets matched (${(widgetRate * 100).toFixed(0)}%)`);
}

writeFileSync(
  join(root, "evals", "results.json"),
  JSON.stringify(
    {
      ranAt: new Date().toISOString(),
      serverUrl,
      model,
      passed,
      total: results.length,
      passRate: rate,
      widgetPassed,
      widgetTotal: widgetChecks.length,
      widgetPassRate: widgetRate,
      results,
    },
    null,
    2,
  ),
);
console.log("Wrote evals/results.json");
