#!/usr/bin/env node
// The release gate: read evals/results.json and fail when the pass rate is below
// the bar. CI runs this against staging after a deploy and blocks the production
// job on its exit code, so one number decides whether the release goes out.
//
// EVAL_MIN_PASS_RATE overrides the bar (default 0.9, which is 27 of the 30
// prompts). Set it as a repository variable in CI rather than editing this file.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const threshold = Number(process.env.EVAL_MIN_PASS_RATE ?? "0.9");
if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
  console.error(`EVAL_MIN_PASS_RATE must be a number between 0 and 1, got "${process.env.EVAL_MIN_PASS_RATE}".`);
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(join(root, "evals", "results.json"), "utf8"));
} catch {
  console.error("No evals/results.json. Run `npm run evals` first.");
  process.exit(2);
}

const total = report.total ?? report.results?.length ?? 0;
const passed = report.passed ?? 0;
const rate = total ? passed / total : 0;

// Step 19: the dashboard set also has an expected widget per prompt. It is
// measured separately, because a run can pick the right tool and the wrong
// screen, and that is exactly the regression this step is exposed to.
const widgetResults = (report.results ?? []).filter((r) => r.expectedWidget);
const widgetTotal = report.widgetTotal ?? widgetResults.length;
const widgetPassed = report.widgetPassed ?? widgetResults.filter((r) => r.widgetPass).length;
const widgetRate = widgetTotal ? widgetPassed / widgetTotal : null;

console.log(`Evals: ${passed}/${total} passed (${(rate * 100).toFixed(1)}%), bar is ${(threshold * 100).toFixed(0)}%`);
if (widgetRate !== null) {
  console.log(`Widgets: ${widgetPassed}/${widgetTotal} matched (${(widgetRate * 100).toFixed(1)}%)`);
}
console.log(`Server: ${report.serverUrl ?? "unknown"}  Model: ${report.model ?? "unknown"}  Ran: ${report.ranAt ?? "unknown"}`);

const byTool = new Map();
for (const r of report.results ?? []) {
  const key = r.expectedTool ?? "unknown";
  const entry = byTool.get(key) ?? { pass: 0, total: 0 };
  entry.total += 1;
  if (r.toolPass) entry.pass += 1;
  byTool.set(key, entry);
}
for (const [tool, entry] of byTool) {
  if (entry.pass < entry.total) console.log(`  ${tool}: ${entry.pass}/${entry.total}`);
}
for (const r of widgetResults) {
  if (!r.widgetPass) {
    console.log(`  widget: ${r.id} expected ${r.expectedWidget}, got ${r.calledWidget ?? "none"}`);
  }
}

if (rate < threshold) {
  console.error(`\nEval gate FAILED: ${(rate * 100).toFixed(1)}% is below ${(threshold * 100).toFixed(0)}%. Production stays on the current version.`);
  process.exit(1);
}

if (widgetRate !== null && widgetRate < threshold) {
  console.error(`\nEval gate FAILED: ${(widgetRate * 100).toFixed(1)}% of prompts got the screen they were designed for, below ${(threshold * 100).toFixed(0)}%. Production stays on the current version.`);
  process.exit(1);
}

console.log(`\nEval gate passed. Safe to promote to production.`);
