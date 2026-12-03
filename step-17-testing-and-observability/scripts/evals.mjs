#!/usr/bin/env node
// Runs the eval set in evals/prompts.json against the Claude API with this
// server attached through the MCP connector. Needs ANTHROPIC_API_KEY and
// MCP_SERVER_URL in the environment (or .dev.vars). Writes evals/results.json.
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

const prompts = JSON.parse(readFileSync(join(root, "evals", "prompts.json"), "utf8")).prompts;

const results = [];
for (const p of prompts) {
  process.stdout.write(`Running ${p.id}... `);
  let calledTool = null;
  let calledWidget = null;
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
        model: "claude-sonnet-4-5",
        max_tokens: 512,
        mcp_servers: [{ type: "url", url: serverUrl, name: "stockroom" }],
        messages: [{ role: "user", content: p.prompt }],
      }),
    });
    const json = await res.json();
    const toolUse = (json.content || []).find((c) => c.type === "tool_use");
    calledTool = toolUse ? toolUse.name : null;
    // Widget inference: a tool result containing a ui:// resource counts as a widget.
    const hasWidget = (json.content || []).some((c) => c.type === "tool_result" && typeof c.content === "string" && c.content.includes("ui://"));
    calledWidget = hasWidget ? "widget" : null;
  } catch (err) {
    console.error(err);
  }
  const toolPass = calledTool === p.expectedTool;
  results.push({ id: p.id, prompt: p.prompt, expectedTool: p.expectedTool, calledTool, toolPass });
  console.log(toolPass ? "PASS" : `FAIL (got ${calledTool})`);
}

const passed = results.filter((r) => r.toolPass).length;
console.log(`\n${passed}/${results.length} passed`);
writeFileSync(join(root, "evals", "results.json"), JSON.stringify({ ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2));
