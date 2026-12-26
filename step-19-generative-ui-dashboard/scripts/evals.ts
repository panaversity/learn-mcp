/**
 * Evals for the Stockroom MCP server (step 17).
 *
 * Part 1 (choice only): read the tool definitions from the staging server's
 * tools/list, ask the model which tool and arguments it would use for each
 * prompt, and score the choice without running anything.
 *
 * Part 2 (read-only run): for the prompts marked "mcp", let the model choose,
 * then really call that tool over MCP and record the result. A tool that is
 * not annotated read-only is never run. Widgets do not render here, so they
 * are checked in the manual pass (evals/manual-pass.md).
 *
 * The model is Groq's OpenAI-compatible API (the bootcamp's usual choice is
 * Claude, but this learner has no Anthropic key). Groq has no MCP connector,
 * so this script is the connector in part 2.
 *
 * Usage:
 *   npm run evals                # part 1, then part 2
 *   npm run evals -- --skip-mcp   # part 1 only
 *   npm run evals -- --dry-run    # validate the prompt set, no network
 *   npm run evals -- --manual     # regenerate evals/manual-pass.md only
 *   npm run evals -- --dataset evals/dashboard-prompts.json \
 *     --results evals/dashboard-results.md --manual evals/dashboard-manual-pass.md
 *                                 # any prompt set, against the same server
 *
 * Needs in .dev.vars: GROQ_API_KEY, EVAL_MCP_URL and EVAL_MCP_TOKEN.
 * EVAL_MODEL is optional. Results are written to evals/results.md.
 * EVAL_MIN_PASS_RATE (0 to 1) makes the script exit 1 when part 1's pass rate
 * is below it; CI uses it to block a release.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, "..");

const PROTOCOL_VERSION = "2026-07-28";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const SYSTEM_PROMPT =
  "You are the sales assistant for Stockroom, a distributor back-office. " +
  "Choose exactly one tool for the user's request and fill in its arguments. " +
  "Company and user identity come from the connection, so never invent them. " +
  "Never answer in plain text.";

type PromptCase = {
  id: string;
  persona: string;
  prompt: string;
  /** What the user should see beyond the primary tool, for the manual pass. */
  note?: string;
  expect: {
    tool: string;
    args: Record<string, unknown>;
    widget: string | null;
    accept?: string[];
  };
  mcp?: boolean;
};

type McpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
};

type Choice = { name: string; args: Record<string, unknown>; invalid?: boolean } | null;

type Part1Row = {
  prompt: PromptCase;
  chosen: string | null;
  args: Record<string, unknown>;
  toolPass: boolean;
  argsPass: boolean | null;
  widgetPass: boolean | null;
  widget: string | null;
  acceptedAlternative: boolean;
  pass: boolean;
};

type Part2Row = {
  prompt: PromptCase;
  chosen: string | null;
  ran: boolean;
  callOk: boolean | null;
  note: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function loadPrompts(path: string): PromptCase[] {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${path} must be a non-empty array.`);
  }
  const ids = new Set<string>();
  return parsed.map((entry, index) => {
    const where = `prompt ${index + 1}`;
    if (!isRecord(entry)) throw new Error(`${where}: must be an object.`);
    const { id, persona, prompt, expect, note, mcp } = entry;
    if (typeof id !== "string" || !id) throw new Error(`${where}: id is required.`);
    if (ids.has(id)) throw new Error(`${where}: duplicate id ${id}.`);
    ids.add(id);
    if (typeof persona !== "string" || !persona) throw new Error(`${id}: persona is required.`);
    if (typeof prompt !== "string" || !prompt) throw new Error(`${id}: prompt is required.`);
    if (!isRecord(expect)) throw new Error(`${id}: expect is required.`);
    const { tool, args, widget, accept } = expect;
    if (typeof tool !== "string" || !tool) throw new Error(`${id}: expect.tool is required.`);
    if (!isRecord(args)) throw new Error(`${id}: expect.args must be an object.`);
    if (!(widget === null || typeof widget === "string")) {
      throw new Error(`${id}: expect.widget must be a string or null.`);
    }
    if (accept !== undefined && (!Array.isArray(accept) || accept.some((name) => typeof name !== "string"))) {
      throw new Error(`${id}: expect.accept must be an array of tool names.`);
    }
    if (note !== undefined && typeof note !== "string") throw new Error(`${id}: note must be a string.`);
    if (mcp !== undefined && typeof mcp !== "boolean") throw new Error(`${id}: mcp must be a boolean.`);
    return {
      id,
      persona,
      prompt,
      ...(typeof note === "string" ? { note } : {}),
      expect: {
        tool,
        args,
        widget,
        ...(Array.isArray(accept) ? { accept: accept as string[] } : {})
      },
      ...(mcp === true ? { mcp: true } : {})
    };
  });
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} in .dev.vars (or the environment) before running the evals.`);
  return value;
}

async function mcpRequest(
  url: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(method === "tools/call" && typeof params.name === "string" ? { "mcp-name": params.name } : {})
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: {
        // The 2026-07-28 spec carries the client's version, name and
        // capabilities in a per-request _meta envelope.
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-19-evals", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {}
        },
        ...params
      }
    })
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`MCP ${method}: HTTP ${response.status}: ${text.slice(0, 300)}`);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  if (!data) throw new Error(`MCP ${method}: the server returned an empty body.`);
  const message = JSON.parse(data) as { result?: Record<string, unknown>; error?: { code?: number; message?: string } };
  if (message.error) throw new Error(`MCP ${method}: ${message.error.code ?? ""} ${message.error.message ?? "error"}`);
  return message.result ?? {};
}

async function fetchTools(url: string, token: string): Promise<McpTool[]> {
  const result = await mcpRequest(url, token, "tools/list", {});
  const tools = result.tools;
  if (!Array.isArray(tools) || tools.length === 0) throw new Error("The staging server returned no tools.");
  return tools as McpTool[];
}

function widgetFor(tool: McpTool | undefined): string | null {
  const uri = tool?._meta?.ui?.resourceUri;
  if (!uri) return null;
  return /widgets\/([^/.]+)\.html/.exec(uri)?.[1] ?? null;
}

function cleanSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...schema };
  delete rest.$schema;
  delete rest.$id;
  return { type: "object", ...rest };
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * POST to Groq, retrying a rate limit or a server error. The free tier limits
 * tokens per minute, and one request carries all the tool definitions, so a
 * 429 is expected: wait for the delay Groq names, then try again.
 */
async function postGroq(apiKey: string, payload: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: payload
    });
    if (!RETRYABLE_STATUS.has(response.status) || attempt >= 6) return response;
    const retryAfter = Number(response.headers.get("retry-after"));
    const errorBody = await response.clone().text();
    const named = Number(/try again in ([0-9.]+)s/.exec(errorBody)?.[1] ?? 0);
    const waitSeconds = retryAfter > 0 ? retryAfter : named > 0 ? named : 10 * attempt;
    const waitMs = Math.min(waitSeconds, 120) * 1000 + 1000;
    console.warn(`Groq HTTP ${response.status}; waiting ${Math.round(waitMs / 1000)}s before retry ${attempt + 1}.`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

async function choose(apiKey: string, model: string, tools: McpTool[], prompt: string): Promise<Choice> {
  const response = await postGroq(apiKey, JSON.stringify({
    model,
    temperature: 0,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt }
    ],
    tools: tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description ?? tool.name,
        parameters: cleanSchema(tool.inputSchema ?? { type: "object", properties: {} })
      }
    })),
    tool_choice: "auto"
  }));
  const body = await response.text();
  if (!response.ok) {
    // Groq validates the model's generated tool call and answers 400 when it
    // does not match the tool's schema. That is a model mistake, not a broken
    // eval, so record the attempted tool as an invalid miss and keep going.
    if (response.status === 400 && body.includes("tool_use_failed")) {
      const attempted = /\\"name\\":\s*\\"([^\\"]+)\\"/.exec(body)?.[1];
      console.warn(`The model produced an invalid tool call${attempted ? ` for ${attempted}` : ""}; recording it as a miss.`);
      return attempted ? { name: attempted, args: {}, invalid: true } : null;
    }
    throw new Error(`Groq request failed: HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  const data = JSON.parse(body) as {
    choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> } }>;
  };
  const call = data.choices?.[0]?.message?.tool_calls?.[0]?.function;
  if (!call?.name) return null;
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(call.arguments || "{}");
    if (isRecord(parsed)) args = parsed;
  } catch {
    // Unreadable arguments: the row still shows the tool was chosen.
  }
  return { name: call.name, args };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || !isRecord(a) && !Array.isArray(a) || !isRecord(b) && !Array.isArray(b)) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  return keysA.length === keysB.length &&
    keysA.every((key, index) => key === keysB[index] && deepEqual(a[key], b[key]));
}

function matchesArgs(expected: Record<string, unknown>, actual: Record<string, unknown>): boolean {
  return Object.entries(expected).every(([key, value]) => deepEqual(value, actual[key]));
}

function scoreChoice(prompt: PromptCase, choice: Choice, tools: McpTool[]): Part1Row {
  const chosen = choice?.name ?? null;
  const args = choice?.args ?? {};
  const accepted = prompt.expect.accept ?? [prompt.expect.tool];
  const toolPass = chosen !== null && choice?.invalid !== true && accepted.includes(chosen);
  const preferred = chosen === prompt.expect.tool;
  const widget = widgetFor(tools.find((tool) => tool.name === chosen));
  const argsPass = preferred ? matchesArgs(prompt.expect.args, args) : null;
  const widgetPass = preferred ? widget === prompt.expect.widget : null;
  return {
    prompt,
    chosen,
    args,
    toolPass,
    argsPass,
    widgetPass,
    widget,
    acceptedAlternative: toolPass && !preferred,
    pass: toolPass && (preferred ? Boolean(argsPass && widgetPass) : true)
  };
}

async function runPart2(
  apiKey: string,
  model: string,
  tools: McpTool[],
  url: string,
  token: string,
  prompts: PromptCase[],
  pace: () => Promise<void>
): Promise<Part2Row[]> {
  const rows: Part2Row[] = [];
  for (const prompt of prompts.filter((entry) => entry.mcp)) {
    const choice = await choose(apiKey, model, tools, prompt.prompt);
    if (!choice) {
      rows.push({ prompt, chosen: null, ran: false, callOk: null, note: "the model chose no tool" });
      continue;
    }
    if (choice.invalid) {
      rows.push({ prompt, chosen: choice.name, ran: false, callOk: null, note: "invalid tool call; not run" });
      continue;
    }
    const tool = tools.find((entry) => entry.name === choice.name);
    if (!tool) {
      rows.push({ prompt, chosen: choice.name, ran: false, callOk: null, note: "unknown tool" });
      continue;
    }
    if (tool.annotations?.readOnlyHint !== true) {
      rows.push({ prompt, chosen: choice.name, ran: false, callOk: null, note: "not read-only, so it was not run" });
      continue;
    }
    try {
      const result = await mcpRequest(url, token, "tools/call", { name: choice.name, arguments: choice.args });
      const isError = result.isError === true;
      const content = Array.isArray(result.content) ? (result.content as Array<{ text?: string }>) : [];
      const text = content.find((item) => typeof item.text === "string")?.text ?? "";
      rows.push({
        prompt,
        chosen: choice.name,
        ran: true,
        callOk: !isError,
        note: `${isError ? "tool error: " : ""}${text.replace(/\s+/g, " ").slice(0, 160)}`
      });
    } catch (error) {
      rows.push({
        prompt,
        chosen: choice.name,
        ran: true,
        callOk: false,
        note: error instanceof Error ? error.message.slice(0, 160) : "the call failed"
      });
    }
    await pace();
  }
  return rows;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function mark(value: boolean | null): string {
  return value === null ? "-" : value ? "pass" : "FAIL";
}

function reviewSignals(part1: Part1Row[]): { mismatches: string[]; alternatives: string[] } {
  const groups = new Map<string, string[]>();
  for (const row of part1) {
    if (row.chosen === row.prompt.expect.tool) continue;
    const key = `${row.prompt.expect.tool} -> ${row.chosen ?? "no tool"}`;
    groups.set(key, [...(groups.get(key) ?? []), row.prompt.id]);
  }
  return {
    mismatches: [...groups.entries()].sort().map(([key, ids]) => `- ${key}: ${ids.join(", ")}`),
    alternatives: part1
      .filter((row) => row.acceptedAlternative)
      .map((row) => `- ${row.prompt.id}: ${row.prompt.expect.tool} was preferred, ${row.chosen} is accepted`)
  };
}

function renderPart1(part1: Part1Row[]): string {
  const lines = [
    "| # | Prompt | Expected | Chosen | Tool | Args | Widget | Result |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  part1.forEach((row, index) => {
    lines.push(
      `| ${index + 1} | ${cell(row.prompt.prompt)} | ${row.prompt.expect.tool} | ${row.chosen ?? "none"} ` +
      `| ${mark(row.toolPass)} | ${mark(row.argsPass)}${row.argsPass === false ? ` (${cell(JSON.stringify(row.args))})` : ""} ` +
      `| ${mark(row.widgetPass)}${row.widget ? ` (${row.widget})` : ""} ` +
      `| ${row.pass ? "pass" : "FAIL"} |`
    );
  });
  const passed = part1.filter((row) => row.pass).length;
  const toolPassed = part1.filter((row) => row.toolPass).length;
  const scoredArgs = part1.filter((row) => row.argsPass !== null);
  const argsPassed = scoredArgs.filter((row) => row.argsPass).length;
  const scoredWidgets = part1.filter((row) => row.widgetPass !== null);
  const widgetsPassed = scoredWidgets.filter((row) => row.widgetPass).length;
  lines.push("");
  lines.push(
    `Totals: ${passed}/${part1.length} passed; tool ${toolPassed}/${part1.length}, ` +
    `arguments ${argsPassed}/${scoredArgs.length}, widget ${widgetsPassed}/${scoredWidgets.length}.`
  );
  return lines.join("\n");
}

function renderPart2(part2: Part2Row[], skipped: boolean): string {
  if (skipped) return "_Skipped with --skip-mcp._";
  const lines = [
    "No widgets are returned by this run; they are checked in the manual pass.",
    "",
    "| # | Prompt | Chosen | Ran | Result | Note |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  part2.forEach((row, index) => {
    lines.push(
      `| ${index + 1} | ${cell(row.prompt.prompt)} | ${row.chosen ?? "none"} | ${row.ran ? "yes" : "no"} ` +
      `| ${mark(row.callOk)} | ${cell(row.note)} |`
    );
  });
  return lines.join("\n");
}

function renderResults(options: {
  model: string;
  dataset: string;
  toolCount: number;
  part1: Part1Row[];
  part2: Part2Row[];
  skipped: boolean;
}): string {
  const signals = reviewSignals(options.part1);
  return [
    "# Eval results",
    "",
    `- Run: ${new Date().toISOString()}`,
    `- Dataset: ${options.dataset}`,
    `- Model: ${options.model} (Groq)`,
    `- Staging tools: ${options.toolCount}`,
    `- Prompts: ${options.part1.length} (${options.part1.filter((row) => row.prompt.mcp).length} marked for the read-only MCP run)`,
    "",
    "## Part 1: choice only",
    "",
    renderPart1(options.part1),
    "",
    "## Tool-set review signals",
    "",
    "Mismatches (expected -> chosen):",
    "",
    ...(signals.mismatches.length ? signals.mismatches : ["- none"]),
    "",
    "Accepted alternatives:",
    "",
    ...(signals.alternatives.length ? signals.alternatives : ["- none"]),
    "",
    "## Part 2: read-only run over MCP",
    "",
    renderPart2(options.part2, options.skipped),
    ""
  ].join("\n");
}

function renderManual(prompts: PromptCase[], dataset: string): string {
  const rows = prompts.map((prompt, index) => {
    const expected = prompt.expect.tool +
      (prompt.expect.widget ? ` -> ${prompt.expect.widget}` : "") +
      (prompt.expect.accept?.length ? ` (or ${prompt.expect.accept.join(", ")})` : "");
    return `| ${index + 1} | ${cell(prompt.prompt)} | ${expected} | ${prompt.note ? cell(prompt.note) : ""} | | | | |`;
  });
  return [
    `# Manual pass: claude.ai, Claude Desktop and ChatGPT (${dataset})`,
    "",
    "The automated eval checks tool choice. This pass checks what only a real host shows:",
    "widget rendering, confirmations, task polling and client-specific tool loading.",
    "",
    "Connect each client to the staging `/mcp` URL, sign in, choose a test company, and run",
    "every prompt. Record **pass**, **fallback** or **fail** per client:",
    "",
    "- **pass**: the right tool ran, the expected widget rendered, and the answer was sensible.",
    "- **fallback**: the client does not support the widget, and the text answer was still correct.",
    "- **fail**: anything else. Note what happened in Notes.",
    "",
    "Also check, once per client:",
    "",
    "- Every widget renders: KPI card, table, chart, order form, report, event feed.",
    "- Destructive tools ask for confirmation (`clear_draft`, `remove_member`, `add_policy_document`).",
    "- `generate_sales_report` returns a task that the report widget tracks.",
    "- The event feed's buttons (start a report, show a customer's orders) work.",
    "- The order form submits through `create_order`.",
    "- Every tool is loaded: no \"tool not found\" for any prompt.",
    "",
    "| # | Prompt | Expected tool and widget | What to expect | claude.ai | Claude Desktop | ChatGPT | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    ""
  ].join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const argv = new Set(args);
  const optionValue = (name: string, fallback: string): string => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1]! : fallback;
  };
  const dataset = optionValue("--dataset", "evals/prompts.json");
  const promptsPath = resolve(projectRoot, dataset);
  const resultsPath = resolve(projectRoot, optionValue("--results", "evals/results.md"));
  const manualPath = resolve(projectRoot, optionValue("--manual", "evals/manual-pass.md"));
  const prompts = loadPrompts(promptsPath);
  const mcpPrompts = prompts.filter((prompt) => prompt.mcp);

  if (argv.has("--dry-run")) {
    console.log(`${dataset}: ${prompts.length} prompts (${mcpPrompts.length} marked for the read-only MCP run).`);
    for (const prompt of prompts) {
      console.log(`- ${prompt.id} (${prompt.persona}): ${prompt.expect.tool}${prompt.expect.widget ? ` -> ${prompt.expect.widget}` : ""}`);
    }
    return;
  }

  if (argv.has("--manual")) {
    writeFileSync(manualPath, renderManual(prompts, dataset), "utf8");
    console.log(`Wrote ${manualPath}`);
    return;
  }

  const apiKey = requireEnv("GROQ_API_KEY");
  const model = process.env.EVAL_MODEL?.trim() || DEFAULT_MODEL;
  const url = requireEnv("EVAL_MCP_URL");
  const token = requireEnv("EVAL_MCP_TOKEN");
  const tools = await fetchTools(url, token);
  const known = new Set(tools.map((tool) => tool.name));
  for (const prompt of prompts) {
    for (const name of [prompt.expect.tool, ...(prompt.expect.accept ?? [])]) {
      if (!known.has(name)) console.warn(`warning: ${prompt.id} expects ${name}, which the staging server does not list.`);
    }
  }
  console.log(`Staging tools: ${tools.length}. Model: ${model}. Prompts: ${prompts.length}.`);

  // Space requests out so a free-tier per-minute token limit is rarely hit;
  // a 429 that still happens is retried by postGroq.
  const delayMs = Number(process.env.EVAL_DELAY_MS ?? 45_000);
  const pace = (): Promise<void> =>
    delayMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, delayMs)) : Promise.resolve();

  const part1: Part1Row[] = [];
  for (const prompt of prompts) {
    const row = scoreChoice(prompt, await choose(apiKey, model, tools, prompt.prompt), tools);
    part1.push(row);
    console.log(`${row.pass ? "PASS" : "FAIL"} ${prompt.id}: expected ${prompt.expect.tool}, got ${row.chosen ?? "none"}`);
    await pace();
  }

  const skipped = argv.has("--skip-mcp");
  const part2 = skipped ? [] : await runPart2(apiKey, model, tools, url, token, prompts, pace);
  if (!skipped) {
    for (const row of part2) {
      console.log(`${row.callOk ? "PASS" : "FAIL"} ${row.prompt.id} (ran ${row.chosen ?? "none"}): ${row.note}`);
    }
  }

  writeFileSync(resultsPath, renderResults({ model, dataset, toolCount: tools.length, part1, part2, skipped }), "utf8");
  console.log(`\nWrote ${resultsPath}`);

  // CI runs with EVAL_MIN_PASS_RATE set, so a drop blocks the release.
  const minPassRate = Number(process.env.EVAL_MIN_PASS_RATE ?? "0");
  const passed = part1.filter((row) => row.pass).length;
  const passRate = part1.length === 0 ? 1 : passed / part1.length;
  if (Number.isFinite(minPassRate) && passRate < minPassRate) {
    console.error(
      `Pass rate ${(passRate * 100).toFixed(1)}% (${passed}/${part1.length}) is below the required ${(minPassRate * 100).toFixed(1)}%.`
    );
    process.exit(1);
  }
}

await main();
