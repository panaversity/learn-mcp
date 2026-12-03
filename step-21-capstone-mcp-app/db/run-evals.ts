// Runs evals/prompts.json against the real, deployed server through
// Claude's own MCP connector (the Messages API's mcp_servers/tools
// fields - confirmed against the current docs at
// https://platform.claude.com/docs/en/agents-and-tools/mcp-connector,
// not assumed from an older version: the connector is beta, the
// current stable header is "mcp-client-2025-11-20", and a tool call
// comes back as a content block of type "mcp_tool_use" with name/
// server_name/input fields, not something older docs or training data
// might show differently). One real signed-in access token (see
// db/eval-auth.ts) is minted once and reused for every prompt, since
// every prompt is testing *tool selection*, not per-user isolation.
//
// Run from your own machine with `npm run evals` (needs ANTHROPIC_API_KEY
// and MCP_BASE_URL set - see evals/README.md). Costs a small amount per
// run (one Messages API call per prompt).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { getEvalAccessToken } from "./eval-auth";

if (existsSync(".dev.vars")) {
  process.loadEnvFile(".dev.vars");
}

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const MCP_BASE_URL = process.env.MCP_BASE_URL;
if (!ANTHROPIC_API_KEY) {
  throw new Error("ANTHROPIC_API_KEY is not set - see evals/README.md.");
}
if (!MCP_BASE_URL || MCP_BASE_URL.includes("localhost")) {
  throw new Error(
    "MCP_BASE_URL must be the real deployed server (not localhost) - the Messages API's " +
      "mcp_servers.url must be publicly reachable over HTTPS.",
  );
}

const MODEL = "claude-sonnet-5-5";
const BETA_HEADER = "mcp-client-2025-11-20";
const ANTHROPIC_VERSION = "2026-10-21";
const MCP_SERVER_NAME = "step21";

interface EvalPrompt {
  id: number;
  prompt: string;
  expectedTool: string | null;
  expectedWidget: string | null;
}

interface McpToolUseBlock {
  type: "mcp_tool_use";
  name: string;
  server_name: string;
  input: Record<string, unknown>;
}

interface EvalResult {
  id: number;
  prompt: string;
  expectedTool: string | null;
  actualTool: string | null;
  expectedWidget: string | null;
  pass: boolean;
}

async function callClaude(prompt: string, accessToken: string): Promise<string | null> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY!,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-beta": BETA_HEADER,
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
      mcp_servers: [
        {
          type: "url",
          url: `${MCP_BASE_URL}/mcp`,
          name: MCP_SERVER_NAME,
          authorization_token: accessToken,
        },
      ],
      tools: [{ type: "mcp_toolset", mcp_server_name: MCP_SERVER_NAME }],
    }),
  });
  if (!response.ok) {
    throw new Error(`Messages API call failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { content: Array<Record<string, unknown> & { type: string }> };
  const toolUse = body.content.find((block) => block.type === "mcp_tool_use") as McpToolUseBlock | undefined;
  return toolUse?.name ?? null;
}

async function main(): Promise<void> {
  const prompts: EvalPrompt[] = JSON.parse(readFileSync("evals/prompts.json", "utf-8"));
  console.log(`Minting a real access token against ${MCP_BASE_URL} ...`);
  const accessToken = await getEvalAccessToken(MCP_BASE_URL!);

  const results: EvalResult[] = [];
  for (const { id, prompt, expectedTool, expectedWidget } of prompts) {
    process.stdout.write(`#${id}: ${prompt.slice(0, 60)}... `);
    try {
      const actualTool = await callClaude(prompt, accessToken);
      const pass = actualTool === expectedTool;
      results.push({ id, prompt, expectedTool, actualTool, expectedWidget, pass });
      console.log(pass ? "PASS" : `FAIL (expected ${expectedTool ?? "no tool"}, got ${actualTool ?? "no tool"})`);
    } catch (error) {
      results.push({ id, prompt, expectedTool, actualTool: null, expectedWidget, pass: false });
      console.log(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const lines = [
    `# Eval results`,
    ``,
    `Run at ${new Date().toISOString()} against \`${MCP_BASE_URL}\`, model \`${MODEL}\`.`,
    ``,
    `**${passed}/${results.length} passed on tool selection.**`,
    ``,
    `The Messages API's response has no field for which \`ui://\` widget actually rendered - ` +
      `that happens entirely inside the client, invisible to this script. The "expected widget" ` +
      `column is only a reminder of what to look for when you run these same prompts by hand in ` +
      `Claude Desktop and ChatGPT (step 5's manual pass) - a tool-selection PASS here is necessary ` +
      `but not sufficient; confirm the widget by eye too.`,
    ``,
    `| id | prompt | expected tool | actual tool | result | expected widget |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.prompt.replace(/\|/g, "\\|").slice(0, 80)} | ${r.expectedTool ?? "_(none)_"} | ${
          r.actualTool ?? "_(none)_"
        } | ${r.pass ? "✅" : "❌"} | ${r.expectedWidget ? `\`${r.expectedWidget}\`` : "_(none)_"} |`,
    ),
    ``,
  ];
  writeFileSync("evals/results.md", lines.join("\n"));
  const passRate = passed / results.length;
  console.log(`\n${passed}/${results.length} passed (${(passRate * 100).toFixed(1)}%). Written to evals/results.md`);

  // EVAL_MIN_PASS_RATE gates a CI release (step 18's own pipeline sets
  // it before the production approval step): a pass rate below this
  // fails the job, which blocks the gated deploy from ever being
  // offered for approval. Default 1.0 (every prompt must pass) when
  // unset, since this script is also run by hand, where "some of them
  // failed" should still be visible as a non-zero exit, not silently
  // accepted.
  const minPassRate = process.env.EVAL_MIN_PASS_RATE ? Number(process.env.EVAL_MIN_PASS_RATE) : 1;
  if (passRate < minPassRate) {
    console.error(
      `Pass rate ${(passRate * 100).toFixed(1)}% is below the required ${(minPassRate * 100).toFixed(1)}%.`,
    );
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
