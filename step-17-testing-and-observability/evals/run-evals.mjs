#!/usr/bin/env node
// =============================================================================
// Step 17 evals — Claude API tool-choice + read-only runs against a STAGING server.
//
// Two modes (npm run evals; `--choice-only` / `--readonly-run` to pick one):
//
//   (a) CHOICE-ONLY: read tool definitions from a staging MCP server's `tools/list`
//       (JSON-RPC over HTTP; NO tool execution), then ask the Claude API which
//       tool + arguments it would pick for each realistic prompt. We score the
//       PICK against evals/prompts.json. Nothing is executed on the server.
//
//   (b) READ-ONLY RUN: attach the staging server via the Claude API MCP connector
//       (`mcp_servers` + `mcp_toolset`), restricted to READ-ONLY tools
//       (readOnlyHint from tools/list), run each prompt briefly, score which
//       tools were called, and assert NO write tool was called. Short output.
//
// REQUIRES: ANTHROPIC_API_KEY in `.dev.vars` (project root) or the environment,
//           and a reachable staging MCP server URL in STAGING_MCP_URL
//           (default http://127.0.0.1:8787/mcp; auth token STAGING_MCP_TOKEN).
//           Model override: ANTHROPIC_MODEL (default claude-sonnet-4-5; verify id).
//
// HONESTY: this harness NEVER fabricates results. With no API key it prints
// instructions and exits 1. Results are written to evals/results/ as JSON +
// a markdown table; NOT RUN here (no Anthropic key in this environment).
// Scaffolding note: the Anthropic MCP-connector request shape (`mcp_toolset`
// fields, beta header) should be verified against current Anthropic docs before
// relying on mode (b); no network access was available to verify it here.
// =============================================================================
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const RESULTS_DIR = join(__dirname, "results");

// ------------------------------------------------------------------ config ----
function loadDevVars(path) {
  const out = {};
  if (!existsSync(path)) return out;
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return out; }
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

const devVars = { ...loadDevVars(join(ROOT, ".dev.vars")), ...loadDevVars(join(__dirname, ".dev.vars")) };
const env = { ...devVars, ...process.env };

const ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY || "";
const ANTHROPIC_MODEL = env.ANTHROPIC_MODEL || "claude-sonnet-4-5";
const ANTHROPIC_BASE_URL = env.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
const ANTHROPIC_VERSION = env.ANTHROPIC_VERSION || "2023-06-01";
const MCP_BETA = env.ANTHROPIC_MCP_BETA || "mcp-client-2025-11-20";
const STAGING_MCP_URL = env.STAGING_MCP_URL || "http://127.0.0.1:8787/mcp";
const STAGING_MCP_TOKEN = env.STAGING_MCP_TOKEN || "";

const args = new Set(process.argv.slice(2));
const RUN_CHOICE = args.has("--choice-only") || (!args.has("--readonly-run"));
const RUN_READONLY = args.has("--readonly-run") || (!args.has("--choice-only"));

const promptsDoc = JSON.parse(readFileSync(join(__dirname, "prompts.json"), "utf8"));
const PROMPTS = promptsDoc.prompts;
const WIDGET_META_KEYS = ["ui/resourceUri", "resourceUri"];

// ------------------------------------------------------------------ helpers ----
function die(msg, code = 1) { console.error(msg); process.exit(code); }

async function httpJson(url, { method = "POST", headers = {}, body, timeoutMs = 60_000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    const text = await res.text();
    return { status: res.status, contentType: res.headers.get("content-type") || "", text };
  } finally { clearTimeout(t); }
}

/** Parse a JSON or SSE (text/event-stream) MCP response body; return the JSON-RPC `result`. */
function parseMcpBody(contentType, text) {
  if (contentType.includes("text/event-stream")) {
    const datas = [];
    for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) datas.push(line.slice(5).trim());
    for (let i = datas.length - 1; i >= 0; i--) {
      try { const msg = JSON.parse(datas[i]); if (msg.result !== undefined || msg.error !== undefined) return msg; } catch { /* keep scanning */ }
    }
    throw new Error("no JSON-RPC message found in SSE stream");
  }
  return JSON.parse(text);
}

/** MCP `tools/list` from the staging server. NO tool execution. */
async function fetchToolList() {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (STAGING_MCP_TOKEN) headers.authorization = `Bearer ${STAGING_MCP_TOKEN}`;
  const res = await httpJson(STAGING_MCP_URL, { headers, body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } });
  if (res.status < 200 || res.status >= 300) throw new Error(`staging tools/list HTTP ${res.status}`);
  const msg = parseMcpBody(res.contentType, res.text);
  if (msg.error) throw new Error(`staging tools/list error: ${JSON.stringify(msg.error)}`);
  const tools = msg.result?.tools;
  if (!Array.isArray(tools)) throw new Error("staging tools/list returned no tools array");
  return tools;
}

function widgetUri(tool) {
  const meta = tool?._meta ?? {};
  const ui = meta.ui ?? {};
  if (typeof ui.resourceUri === "string") return ui.resourceUri;
  for (const k of WIDGET_META_KEYS) if (typeof meta[k] === "string") return meta[k];
  return null;
}

// ------------------------------------------------------- deep-partial match ----
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a == null || b == null) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === "object") {
    const ka = Object.keys(a); const kb = Object.keys(b ?? {});
    if (ka.length !== kb.length) return false;
    return ka.every((k) => deepEqual(a[k], b?.[k]));
  }
  return false;
}

/** deep-partial: every key in `expected` must deep-equal actual; extra actual keys ignored. */
function partialMatch(expected, actual) {
  if (expected === null || expected === undefined) return true; // no args required
  if (actual === null || actual === undefined) return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false;
    return expected.every((e, i) => partialMatch(e, actual[i]));
  }
  if (typeof expected === "object") {
    if (typeof actual !== "object") return false;
    return Object.entries(expected).every(([k, v]) => partialMatch(v, actual[k]));
  }
  return deepEqual(expected, actual);
}

// ------------------------------------------------------------- Claude API ----
async function claude(messages, { system, tools, mcpServers, maxTokens = 1024, extra = {} } = {}) {
  const headers = {
    "content-type": "application/json",
    "x-api-key": ANTHROPIC_API_KEY,
    "anthropic-version": ANTHROPIC_VERSION,
  };
  if (mcpServers) headers["anthropic-beta"] = MCP_BETA;
  const body = { model: ANTHROPIC_MODEL, max_tokens: maxTokens, messages, ...extra };
  if (system) body.system = system;
  if (tools) body.tools = tools;
  if (mcpServers) body.mcp_servers = mcpServers;
  const res = await httpJson(`${ANTHROPIC_BASE_URL}/v1/messages`, { headers, body });
  if (res.status < 200 || res.status >= 300) throw new Error(`Claude API HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  return JSON.parse(res.text);
}

function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}

function textBlocks(content) {
  if (!Array.isArray(content)) return "";
  return content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
}
function toolUseBlocks(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b.type === "tool_use" || b.type === "mcp_tool_use").map((b) => ({ name: b.name, input: b.input ?? {}, server: b.server_name ?? null }));
}

// ------------------------------------------------------------- mode (a) ----
const CHOICE_SYSTEM = `You are evaluating an MCP server's tool-choice. You are given the server's tool definitions (name, description, inputSchema, _meta). For the user's prompt, pick the SINGLE best tool and the arguments you would call it with. DO NOT execute anything. Reply with ONLY a JSON object, no prose: {"tool": "<tool name>", "arguments": { ... }}. If no tool fits, reply {"tool": null, "arguments": {}}.`;

async function runChoiceOnly(tools) {
  const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, _meta: t._meta ?? {} }));
  const byName = new Map(tools.map((t) => [t.name, t]));
  const rows = [];
  for (const p of PROMPTS) {
    let picked = null; let error = null;
    try {
      const res = await claude(
        [{ role: "user", content: `Tool definitions:\n${JSON.stringify(toolDefs)}\n\nUser prompt:\n${p.prompt}` }],
        { system: CHOICE_SYSTEM, maxTokens: 800 },
      );
      picked = extractJson(textBlocks(res.content));
    } catch (e) { error = String(e?.message ?? e); }
    const actualTool = picked?.tool ?? null;
    const actualArgs = picked?.arguments ?? {};
    const expectedWidget = p.expectedWidget ?? null;
    const actualWidget = actualTool ? widgetUri(byName.get(actualTool)) : null;
    const toolCorrect = actualTool === p.expectedTool;
    const argsCorrect = toolCorrect && partialMatch(p.expectedArguments ?? null, actualArgs);
    const widgetCorrect = toolCorrect && (actualWidget ?? null) === expectedWidget;
    rows.push({
      id: p.id, role: p.role, mode: "choice-only", prompt: p.prompt,
      expectedTool: p.expectedTool, actualTool,
      expectedArguments: p.expectedArguments ?? null, actualArguments: actualArgs,
      expectedWidget, actualWidget,
      toolCorrect, argsCorrect, widgetCorrect, error,
    });
  }
  return rows;
}

// ------------------------------------------------------------- mode (b) ----
const READONLY_SYSTEM = `Answer briefly using ONLY read-only tools from the attached "staging" MCP server. Do not call any write tool. Keep output short.`;

async function runReadonly(tools, readonlyNames) {
  const serverCfg = { type: "url", url: STAGING_MCP_URL, name: "staging" };
  if (STAGING_MCP_TOKEN) serverCfg.authorization_token = STAGING_MCP_TOKEN;
  // Allowlist read-only tools. The Messages API has no `allowed_tools` field: disable everything
  // by default, then enable only the tools whose tools/list annotation says readOnlyHint:true.
  // (See platform.claude.com/docs/en/agents-and-tools/mcp-connector#mcp-toolset-configuration.)
  const mcpToolset = {
    type: "mcp_toolset",
    mcp_server_name: "staging",
    default_config: { enabled: false },
    configs: Object.fromEntries(readonlyNames.map((name) => [name, { enabled: true }])),
  };
  const rows = [];
  for (const p of PROMPTS) {
    let called = []; let error = null; let textOut = "";
    try {
      const res = await claude(
        [{ role: "user", content: p.prompt }],
        { system: READONLY_SYSTEM, mcpServers: [serverCfg], tools: [mcpToolset], maxTokens: 800 },
      );
      called = toolUseBlocks(res.content);
      textOut = textBlocks(res.content).slice(0, 400);
    } catch (e) { error = String(e?.message ?? e); }
    const calledNames = called.map((c) => c.name);
    const toolCorrect = calledNames.includes(p.expectedTool);
    const noWriteCalled = calledNames.every((n) => readonlyNames.includes(n));
    rows.push({
      id: p.id, role: p.role, mode: "readonly-run", prompt: p.prompt,
      expectedTool: p.expectedTool, actualToolsCalled: calledNames,
      toolCorrect, noWriteCalled, outputPreview: textOut, error,
    });
  }
  return rows;
}

// --------------------------------------------------------- results table ----
function esc(s) { return String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "); }

function renderTable(rows, mode) {
  if (mode === "choice-only") {
    const header = "| id | role | expectedTool | actualTool | tool✓ | args✓ | widget✓ | expectedWidget | actualWidget |";
    const sep = "|---|---|---|---|---|---|---|---|---|";
    const body = rows.map((r) => `| ${esc(r.id)} | ${esc(r.role)} | ${esc(r.expectedTool)} | ${esc(r.actualTool)} | ${r.toolCorrect ? "✅" : "❌"} | ${r.argsCorrect ? "✅" : "❌"} | ${r.widgetCorrect ? "✅" : "❌"} | ${esc(r.expectedWidget)} | ${esc(r.actualWidget)} |`);
    return [header, sep, ...body].join("\n");
  }
  const header = "| id | role | expectedTool | toolsCalled | tool✓ | noWrite✓ |";
  const sep = "|---|---|---|---|---|---|";
  const body = rows.map((r) => `| ${esc(r.id)} | ${esc(r.role)} | ${esc(r.expectedTool)} | ${esc((r.actualToolsCalled ?? []).join(", "))} | ${r.toolCorrect ? "✅" : "❌"} | ${r.noWriteCalled ? "✅" : "❌"} |`);
  return [header, sep, ...body].join("\n");
}

function summarize(rows, mode) {
  const n = rows.length || 1;
  if (mode === "choice-only") {
    return { total: rows.length, toolCorrect: rows.filter((r) => r.toolCorrect).length, argsCorrect: rows.filter((r) => r.argsCorrect).length, widgetCorrect: rows.filter((r) => r.widgetCorrect).length, errors: rows.filter((r) => r.error).length, toolAccuracy: +(rows.filter((r) => r.toolCorrect).length / n).toFixed(3), argsAccuracy: +(rows.filter((r) => r.argsCorrect).length / n).toFixed(3), widgetAccuracy: +(rows.filter((r) => r.widgetCorrect).length / n).toFixed(3) };
  }
  return { total: rows.length, toolCorrect: rows.filter((r) => r.toolCorrect).length, noWriteCalled: rows.filter((r) => r.noWriteCalled).length, errors: rows.filter((r) => r.error).length, toolAccuracy: +(rows.filter((r) => r.toolCorrect).length / n).toFixed(3), noWriteRate: +(rows.filter((r) => r.noWriteCalled).length / n).toFixed(3) };
}

// ------------------------------------------------------------------ main ----
async function main() {
  if (!ANTHROPIC_API_KEY) {
    die(
      "EVALS NOT RUN — missing ANTHROPIC_API_KEY.\n" +
      "  Add ANTHROPIC_API_KEY=\"sk-ant-...\" to .dev.vars (project root; git-ignored; see .dev.vars.example)\n" +
      "  or export ANTHROPIC_API_KEY in your environment. No results are produced; nothing is fabricated.",
    );
  }

  console.error(`[evals] model=${ANTHROPIC_MODEL} staging=${STAGING_MCP_URL}`);

  let tools;
  try { tools = await fetchToolList(); }
  catch (e) { die(`EVALS NOT RUN — cannot reach staging MCP server tools/list at ${STAGING_MCP_URL}: ${e?.message ?? e}`); }

  const readonlyNames = tools.filter((t) => t?.annotations?.readOnlyHint === true).map((t) => t.name);
  console.error(`[evals] ${tools.length} tools; ${readonlyNames.length} read-only`);

  mkdirSync(RESULTS_DIR, { recursive: true });
  const allRows = [];
  const sections = [];

  if (RUN_CHOICE) {
    console.error("[evals] (a) choice-only...");
    const rows = await runChoiceOnly(tools);
    allRows.push(...rows);
    const s = summarize(rows, "choice-only");
    sections.push(`### (a) Choice-only\n\n${renderTable(rows, "choice-only")}\n\n**Summary:** ${JSON.stringify(s)}\n`);
    writeFileSync(join(RESULTS_DIR, "choice-only.json"), JSON.stringify({ summary: s, rows }, null, 2));
  }

  if (RUN_READONLY && !STAGING_MCP_URL.startsWith("https://")) {
    // The Messages API MCP connector only accepts https:// server URLs. A local `wrangler dev`
    // server is http://; expose it through a tunnel or point STAGING_MCP_URL at a deployed staging
    // server. Mode (a) still runs (it only reads tools/list over HTTP), so we skip (b) explicitly.
    console.error(`[evals] (b) SKIPPED: the MCP connector requires an https:// staging URL, got ${STAGING_MCP_URL}`);
    sections.push("### (b) Read-only run (MCP connector, read-only tools)\n\n**SKIPPED — staging URL is not https://.** Mode (a) still ran.\n");
  } else if (RUN_READONLY) {
    console.error("[evals] (b) read-only run with staging attached via MCP connector...");
    const rows = await runReadonly(tools, readonlyNames);
    allRows.push(...rows);
    const s = summarize(rows, "readonly-run");
    sections.push(`### (b) Read-only run (MCP connector, read-only tools)\n\n${renderTable(rows, "readonly-run")}\n\n**Summary:** ${JSON.stringify(s)}\n`);
    writeFileSync(join(RESULTS_DIR, "readonly-run.json"), JSON.stringify({ summary: s, rows }, null, 2));
  }

  const md = `# Step 17 eval results\n\nGenerated ${new Date().toISOString()}. Model: ${ANTHROPIC_MODEL}. Staging: ${STAGING_MCP_URL}.\nPrompt set: evals/prompts.json (${PROMPTS.length} prompts; sales_manager + staff).\n\n${sections.join("\n")}\n`;
  writeFileSync(join(RESULTS_DIR, "RESULTS.md"), md);
  writeFileSync(join(RESULTS_DIR, "results.json"), JSON.stringify(allRows, null, 2));
  console.error(`[evals] wrote ${join(RESULTS_DIR, "RESULTS.md")}`);
}

main().catch((e) => die(`EVALS FAILED: ${e?.stack ?? e}`));
