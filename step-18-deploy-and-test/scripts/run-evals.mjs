// Step 17: the tool-selection eval (npm run evals).
//
// Tests prove the code is right; this checks the MODEL picks the right tool
// from our names and descriptions. Two parts:
//
//   1. Choice only (all 30 prompts in evals/prompts.json). Read the live tool
//      definitions from the server's tools/list, send each prompt to the Claude
//      API with those definitions, and record which tool and arguments the
//      model chooses. Nothing runs: the model's tool call is never executed.
//   2. Live (the prompts marked "live", read-only only). Attach the server
//      through the Claude API's MCP connector, which really calls the tools.
//      The connector returns no widgets, so widgets are checked by hand
//      (evals/manual-pass.md).
//
// Writes evals/results/<date>-automated.md (a table) and .json (the raw picks).
//
// Needs, in .dev.vars (git-ignored, never committed):
//   ANTHROPIC_API_KEY   your Claude API key (each run costs about $1 to $2)
//   EVAL_SERVER_URL     the staging server, e.g. https://learn-mcp-step-18.<you>.workers.dev
//   EVAL_EMAIL / EVAL_PASSWORD   a dedicated eval account on that server, never your own
//     (or EVAL_ACCESS_TOKEN, an access token you already have)
// Optional: EVAL_MODEL (default claude-opus-5-5).
//
// Flags: --choice-only, --live-only, --only=P01,P05
//   --gate        step 18's release gate: exit 1 only if a score drops below
//                 evals/gate.json (CI runs it against staging before production)
//   --list-tools  only sign in and list the tools (no API key, no cost): checks
//                 the eval account and the server before a paid run, and is
//                 what you need for the manual pass (evals/manual-pass.md).
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

const vars = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const env = (name) => process.env[name] ?? vars[name];
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith("--") && !a.includes("=")));
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

const SERVER = env("EVAL_SERVER_URL")?.replace(/\/+$/, "");
const MODEL = env("EVAL_MODEL") ?? "claude-opus-5-5";
const PROTOCOL_VERSION = "2026-07-28";
const LIST_ONLY = flags.has("--list-tools");
for (const [name, value] of [["ANTHROPIC_API_KEY", LIST_ONLY ? "not needed" : env("ANTHROPIC_API_KEY")], ["EVAL_SERVER_URL", SERVER]]) {
  if (!value) fail(`${name} is missing. Add it to .dev.vars (see the top of scripts/run-evals.mjs).`);
}
if (SERVER.startsWith("http://localhost")) fail("The MCP connector calls the server from Anthropic's side, so EVAL_SERVER_URL must be a deployed server, not localhost.");

const suite = JSON.parse(readFileSync("evals/prompts.json", "utf8"));
const prompts = suite.prompts.filter((p) => !only || only.includes(p.id));
const client = LIST_ONLY ? null : new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") });
const SYSTEM = `You are Stockroom's sales assistant. Today is ${suite.today}. Use the tools to act for the signed-in user. If a request needs a tool, call it.`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

// ---------- signing in, as Claude or ChatGPT would ----------

/** An access token for /mcp: EVAL_ACCESS_TOKEN, or the OAuth flow with the eval account. */
async function accessToken() {
  if (env("EVAL_ACCESS_TOKEN")) return env("EVAL_ACCESS_TOKEN");
  const email = env("EVAL_EMAIL");
  const password = env("EVAL_PASSWORD");
  if (!email || !password) fail("Add EVAL_EMAIL and EVAL_PASSWORD (a dedicated eval account) or EVAL_ACCESS_TOKEN to .dev.vars.");

  const cookies = new Map();
  const send = async (path, body, type = "application/json") => {
    const headers = { origin: SERVER, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = type;
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(SERVER + path, { method: body === undefined ? "GET" : "POST", headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
    }
    const text = await res.text();
    if (res.status === 429) fail(`Sign-in step ${path} was rate limited (429): the server limits sign-ins per address. Wait a minute and run it again.`);
    if (!res.ok) fail(`Sign-in step ${path} failed with ${res.status}. Check EVAL_EMAIL, EVAL_PASSWORD and EVAL_SERVER_URL.`);
    return text ? JSON.parse(text) : {};
  };
  const json = (path, body) => send(path, body === undefined ? undefined : JSON.stringify(body));
  const signed = (url) => new URL(url, SERVER).search.slice(1);
  const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

  const redirectUri = "http://127.0.0.1:9999/callback";
  const { client_id } = await json("/api/auth/oauth2/register", {
    client_name: "Stockroom eval script", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], application_type: "native",
  });
  await json("/api/auth/sign-in/email", { email, password });
  const [company] = await json("/api/auth/organization/list");
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const query = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirectUri, state: "eval", code_challenge: challenge, code_challenge_method: "S256",
    // Read and write: the choice-only part never runs a tool, and the live part runs read-only tools only.
    scope: "openid profile email offline_access stockroom:read stockroom:write", resource: `${SERVER}/mcp`,
  });
  const picker = await json(`/api/auth/oauth2/authorize?${query}`);
  await json("/api/auth/organization/set-active", { organizationId: company.id });
  const consent = await json("/api/auth/oauth2/continue", { postLogin: true, oauth_query: signed(picker.url) });
  const back = await json("/api/auth/oauth2/consent", { accept: true, oauth_query: signed(consent.url) });
  const code = new URL(back.url).searchParams.get("code");
  const tokens = await send("/api/auth/oauth2/token", new URLSearchParams({
    grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri, client_id, resource: `${SERVER}/mcp`,
  }).toString(), "application/x-www-form-urlencoded");
  return tokens.access_token;
}

/** The live tool definitions, exactly as a client sees them. */
async function listTools(token) {
  const res = await fetch(`${SERVER}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`,
      "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": "tools/list",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION, "io.modelcontextprotocol/clientCapabilities": {},
    } } }),
  });
  const text = await res.text();
  // A 503 on the first call usually means Neon was asleep (the tenant lookup timed out): run it again.
  if (!res.ok) fail(`tools/list failed with ${res.status}.${res.status === 503 ? " The database was probably waking up: run it again in a few seconds." : ""}`);
  const data = text.includes("data:") ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("") : text;
  return JSON.parse(data).result.tools;
}

// ---------- checking a choice ----------

/** Partial match: strings contain (any case), numbers and booleans equal. Returns the arguments that didn't match. */
function argProblems(expected, actual = {}) {
  return Object.entries(expected).filter(([key, want]) => {
    const got = actual[key];
    if (typeof want === "string") return typeof got !== "string" || !got.toLowerCase().includes(want.toLowerCase());
    return got !== want;
  }).map(([key, want]) => `${key}: wanted ${JSON.stringify(want)}, got ${JSON.stringify(actual[key])}`);
}

function grade(p, chosen, input) {
  const okTool = chosen === p.expect.tool || (p.also_ok ?? []).includes(chosen);
  const problems = chosen === p.expect.tool ? argProblems(p.expect.args, input) : [];
  return { tool_ok: okTool, args_ok: okTool && problems.length === 0, problems };
}

/** Runs `fn` over `items`, at most `n` at a time, keeping their order. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// ---------- part 1: choice only ----------

async function choiceOnly(tools) {
  // Same name, description and input schema the client sees ($schema dropped:
  // it only names the JSON Schema dialect).
  const defs = tools.map(({ name, description, inputSchema: { $schema, ...input_schema } }) => ({ name, description, input_schema }));
  // The 29 definitions are the same for every prompt: cache them, so the 30
  // requests pay full price for them once (book: keep a stable prefix).
  defs.at(-1).cache_control = { type: "ephemeral" };
  return pool(prompts, 4, async (p) => {
    const res = await client.messages.create({
      model: MODEL, max_tokens: 4096, system: SYSTEM, tools: defs, messages: [{ role: "user", content: p.prompt }],
    });
    const call = res.content.find((b) => b.type === "tool_use");
    const g = grade(p, call?.name ?? null, call?.input);
    return { id: p.id, prompt: p.prompt, expected: p.expect.tool, chosen: call?.name ?? `(no tool: ${res.stop_reason})`, input: call?.input ?? null, ...g,
      widget: suite.widgets[call?.name] ?? null, usage: res.usage };
  });
}

// ---------- part 2: live, through the MCP connector ----------

async function live(token) {
  const livePrompts = prompts.filter((p) => p.live);
  return pool(livePrompts, 2, async (p) => {
    const res = await client.beta.messages.create({
      model: MODEL, max_tokens: 8192, system: SYSTEM, betas: ["mcp-client-2025-11-20"],
      mcp_servers: [{ type: "url", url: `${SERVER}/mcp`, name: "stockroom", authorization_token: token }],
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
      messages: [{ role: "user", content: p.prompt }],
    });
    const call = res.content.find((b) => b.type === "mcp_tool_use");
    const result = res.content.find((b) => b.type === "mcp_tool_result");
    const g = grade(p, call?.name ?? null, call?.input);
    return { id: p.id, prompt: p.prompt, expected: p.expect.tool, chosen: call?.name ?? `(no tool: ${res.stop_reason})`, ...g,
      ran_ok: Boolean(result) && !result.is_error, usage: res.usage };
  });
}

// ---------- report ----------

const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 90);
const mark = (b) => (b ? "pass" : "FAIL");

const token = await accessToken();
const tools = await listTools(token);
console.log(`${tools.length} tools from ${SERVER}; model ${MODEL}`);
if (LIST_ONLY) {
  for (const t of tools) console.log(`  ${t.name}${t.annotations?.readOnlyHint ? " (read-only)" : ""}`);
  const missing = [...new Set(suite.prompts.map((p) => p.expect.tool))].filter((name) => !tools.some((t) => t.name === name));
  if (missing.length) fail(`evals/prompts.json expects tools the server doesn't list: ${missing.join(", ")}`);
  process.exit(0);
}

const choice = flags.has("--live-only") ? [] : await choiceOnly(tools);
const liveRows = flags.has("--choice-only") ? [] : await live(token);

const date = new Date().toISOString().slice(0, 10);
const lines = [`# Automated eval, ${date}`, "", `Server: ${SERVER}. Model: ${MODEL}. Tools listed: ${tools.length}.`, ""];
if (choice.length) {
  const tp = choice.filter((r) => r.tool_ok).length, ap = choice.filter((r) => r.args_ok).length;
  lines.push(`## Part 1: choice only (${tp}/${choice.length} right tool, ${ap}/${choice.length} right tool and arguments)`, "",
    "| ID | Prompt | Expected | Chosen | Tool | Args | Widget | Notes |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...choice.map((r) => `| ${r.id} | ${cell(r.prompt)} | ${r.expected} | ${r.chosen} | ${mark(r.tool_ok)} | ${mark(r.args_ok)} | ${r.widget ?? "none"} | ${cell(r.problems.join("; "))} |`), "");
}
if (liveRows.length) {
  const lp = liveRows.filter((r) => r.tool_ok && r.ran_ok).length;
  lines.push(`## Part 2: live through the MCP connector (${lp}/${liveRows.length} right tool and ran without error)`, "",
    "| ID | Prompt | Expected | Chosen | Tool | Ran | Notes |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...liveRows.map((r) => `| ${r.id} | ${cell(r.prompt)} | ${r.expected} | ${r.chosen} | ${mark(r.tool_ok)} | ${mark(r.ran_ok)} | ${cell(r.problems.join("; "))} |`), "");
}
const all = [...choice, ...liveRows];
const tokens = all.reduce((t, r) => ({ in: t.in + (r.usage?.input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0), cached: t.cached + (r.usage?.cache_read_input_tokens ?? 0), out: t.out + (r.usage?.output_tokens ?? 0) }), { in: 0, cached: 0, out: 0 });
lines.push(`Tokens: ${tokens.in} input, ${tokens.cached} read from cache, ${tokens.out} output.`, "", "Widgets are not checked here: see evals/manual-pass.md.");

mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/${date}-automated.md`, lines.join("\n") + "\n");
writeFileSync(`evals/results/${date}-automated.json`, JSON.stringify({ server: SERVER, model: MODEL, choice, live: liveRows }, null, 2) + "\n");
console.log(lines.join("\n"));
// Step 18: --gate is the release gate CI runs against staging. One miss is
// normal for a model choosing among ~30 tools, so the gate doesn't demand a
// perfect run: it fails only if a score DROPS below evals/gate.json, the last
// accepted scores. Raise them when the tools improve; never lower them to let
// a failing release through.
if (flags.has("--gate")) {
  const gate = JSON.parse(readFileSync("evals/gate.json", "utf8"));
  const scores = {
    choice_right_tool: choice.filter((r) => r.tool_ok).length,
    live_right_tool_and_ran: liveRows.filter((r) => r.tool_ok && r.ran_ok).length,
  };
  const drops = Object.entries(scores).filter(([name, score]) => score < gate[name]);
  for (const [name, score] of Object.entries(scores)) console.log(`gate ${name}: ${score} (minimum ${gate[name]})`);
  if (drops.length) fail(`Release blocked: ${drops.map(([name]) => name).join(", ")} dropped below evals/gate.json.`);
  console.log("Release gate passed.");
  process.exit(0);
}
const failed = all.some((r) => !r.tool_ok || r.ran_ok === false);
process.exit(failed ? 1 : 0);
