// scripts/evals.mjs — Step-17-style AUTOMATED EVAL (choice-only), run against a DEPLOYED STAGING server.
//
// What it does:
//   1. Reads tool definitions from the staging MCP server `tools/list` (or a committed snapshot via TOOLS_SNAPSHOT).
//   2. Sends each realistic prompt from evals/tool-selection.json to the Anthropic API with those tool definitions
//      (NO tools are executed; choice-only; read-only safe).
//   3. Checks which tool the model CHOOSES against `expected_tool`.
//   4. Emits a results table (JSON). NO results are fabricated; nothing is printed as a pass unless it really passed.
//   5. BLOCKS (exit 1) if pass_rate < max(MIN_PASS_RATE, evals/baseline.json.pass_rate)  -> "block release if pass rate drops".
//
// Required env (CI secrets; NEVER committed):
//   ANTHROPIC_API_KEY   Anthropic API key (CI secret). If unset, this script FAILS (no silent skip, no fake pass).
//   MCP_URL             Staging MCP endpoint, e.g. https://learn-mcp-step-19-staging...workers.dev/mcp (required unless TOOLS_SNAPSHOT).
//   MCP_ACCESS_TOKEN    Bearer token for the staging MCP server (Better Auth OAuth token for a staging test user; CI secret).
// Optional:
//   ANTHROPIC_MODEL     Model id (default 'claude-sonnet-4-5'; VERIFY against your Anthropic account; no output is invented).
//   MIN_PASS_RATE       Minimum pass rate (default 0.9). Combined with committed baseline (see evals/baseline.json).
//   TOOLS_SNAPSHOT      Path to a JSON { tools: [...] } snapshot instead of fetching tools/list (e.g. choice-only offline run).
//   EVALS_FILE          Override evals/tool-selection.json.
//   RESULTS_OUT         Write results JSON to this path as well.
//
// Manual widget checks are NOT done here (no widgets over the choice-only path); see CROSS-CLIENT-TEST-PLAN.md.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

function fail(msg, code = 1) { console.error(`evals: ${msg}`); process.exit(code); }

// ---------- MCP over streamable HTTP ----------

function parseSseOrJson(text) {
  // Streamable HTTP may return JSON or text/event-stream. Collect `data:` payloads.
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed);
  const datas = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("data:")) datas.push(line.slice(5).trim());
  }
  for (let i = datas.length - 1; i >= 0; i--) {
    try { return JSON.parse(datas[i]); } catch { /* keep scanning */ }
  }
  return null;
}

async function mcpRpc(url, token, sessionId, method, params, id) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const sid = res.headers.get("mcp-session-id") ?? sessionId ?? null;
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP ${method} HTTP ${res.status}: ${text.slice(0, 300)}`);
  const msg = parseSseOrJson(text);
  if (msg && msg.error) throw new Error(`MCP ${method} error: ${JSON.stringify(msg.error).slice(0, 300)}`);
  return { msg, sessionId: sid };
}

async function fetchToolsFromStaging(url, token) {
  const init = await mcpRpc(url, token, null, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "step-19-evals", version: "0.0.0" },
  }, 1);
  const sessionId = init.sessionId;
  // notifications/initialized (no id; no response body expected)
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
  } catch { /* best effort */ }
  const list = await mcpRpc(url, token, sessionId, "tools/list", {}, 2);
  const tools = list.msg?.result?.tools;
  if (!Array.isArray(tools)) throw new Error("tools/list did not return a tools array");
  return tools;
}

// ---------- Anthropic ----------

function toAnthropicTool(t) {
  return {
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema ?? t.input_schema ?? { type: "object", properties: {} },
  };
}

async function askAnthropic(apiKey, model, tools, prompt) {
  const res = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      tools,
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${text.slice(0, 300)}`);
  const msg = JSON.parse(text);
  const uses = (msg.content ?? []).filter((b) => b.type === "tool_use").map((b) => b.name);
  return uses;
}

// ---------- main ----------

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) fail("ANTHROPIC_API_KEY is not set (CI secret). Refusing to fake results.");

  const model = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5";
  const minPassRate = Number(process.env.MIN_PASS_RATE ?? "0.9");

  const evalsFile = process.env.EVALS_FILE ?? fileURLToPath(new URL("../evals/tool-selection.json", import.meta.url));
  // Accepts both eval shapes: { questions: [...] } (tool-selection.json) and
  // { prompts: [...] } (dashboard-intents.json, the 20-prompt dashboard set).
  const parsed = JSON.parse(readFileSync(evalsFile, "utf8"));
  const questions = parsed.questions ?? parsed.prompts;
  if (!Array.isArray(questions) || questions.length === 0) fail("no questions in evals file");

  let mcpTools;
  if (process.env.TOOLS_SNAPSHOT) {
    mcpTools = JSON.parse(readFileSync(process.env.TOOLS_SNAPSHOT, "utf8")).tools ?? [];
  } else {
    const url = process.env.MCP_URL;
    if (!url) fail("MCP_URL is not set (staging MCP endpoint). Refusing to fake results.");
    mcpTools = await fetchToolsFromStaging(url, process.env.MCP_ACCESS_TOKEN);
  }
  const tools = mcpTools.map(toAnthropicTool);
  if (tools.length === 0) fail("no tools available from server/snapshot");

  const results = [];
  for (const q of questions) {
    let chosen = [];
    let error = null;
    try {
      chosen = await askAnthropic(apiKey, model, tools, q.prompt);
    } catch (e) {
      error = String(e?.message ?? e);
    }
    const picked = chosen[0] ?? null;
    const pass = !error && picked === q.expected_tool;
    results.push({ prompt: q.prompt, expected_tool: q.expected_tool, chosen_tool: picked, chosen_all: chosen, pass, error });
  }

  const passed = results.filter((r) => r.pass).length;
  const passRate = results.length ? passed / results.length : 0;

  let baseline = null;
  try { baseline = JSON.parse(readFileSync(fileURLToPath(new URL("../evals/baseline.json", import.meta.url)), "utf8")).pass_rate; } catch { /* no baseline */ }
  const baselineNum = typeof baseline === "number" ? baseline : 0;
  const threshold = Math.max(minPassRate, baselineNum);

  const summary = {
    model,
    tools_listed: tools.length,
    total: results.length,
    passed,
    pass_rate: passRate,
    min_pass_rate: minPassRate,
    baseline_pass_rate: baselineNum || null,
    block_threshold: threshold,
    results,
  };

  console.log(JSON.stringify(summary, null, 2));
  if (process.env.RESULTS_OUT) writeFileSync(process.env.RESULTS_OUT, JSON.stringify(summary, null, 2));

  if (passRate + 1e-9 < threshold) {
    console.error(`evals: pass rate ${passRate.toFixed(3)} < threshold ${threshold.toFixed(3)} — BLOCKING RELEASE`);
    process.exit(1);
  }
  console.error(`evals: pass rate ${passRate.toFixed(3)} >= threshold ${threshold.toFixed(3)} — OK`);
}

main().catch((e) => fail(String(e?.message ?? e)));
