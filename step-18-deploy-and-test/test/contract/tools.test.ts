import { beforeAll, describe, expect, it } from "vitest";
import { postMcp, readBody } from "../helpers/mcp";
import { signIn } from "../helpers/sign-in";

/**
 * Step 17: the tool contract. Tool names, descriptions, schemas and
 * annotations are prompts for the model (AGENTS.md), so they are tested like
 * code. Read through tools/list, exactly as Claude and ChatGPT see them.
 * Needs no Neon, so it also runs in CI without a database.
 */
type JsonSchema = { type?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[] };
type Tool = {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
};

let tools: Tool[] = [];
beforeAll(async () => {
  const { token } = await signIn("Contract tester");
  const body = await readBody(await postMcp(token, "tools/list"));
  tools = (body.result as unknown as { tools: Tool[] }).tools;
});

/** Every property name anywhere in a JSON Schema, nested objects and arrays included. */
function propertyNames(schema: JsonSchema | undefined): string[] {
  if (!schema) return [];
  const own = Object.keys(schema.properties ?? {});
  const nested = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
  ].flatMap(propertyNames);
  return [...own, ...nested];
}

// Names that only ever read. A tool named like this must say so in its annotations.
const READ_PREFIX = /^(list|get|find|search|describe|view|answer|compare)_/;
// The company and user come only from the verified token, never from input (AGENTS.md, Multi-tenancy).
const TENANT_FIELD = /^(org|organization|company|tenant|user)_?id$/i;

describe("tool contract", () => {
  it("lists every tool the server registers", () => {
    expect(tools.length).toBeGreaterThanOrEqual(29);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });

  it("every tool has a snake_case name and a description the model can choose by", () => {
    for (const tool of tools) {
      expect(tool.name, tool.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(tool.description?.length ?? 0, `${tool.name} description is too short to choose by`).toBeGreaterThanOrEqual(80);
    }
  });

  // generate_sales_report is the one deliberate exception: run as an MCP Task
  // it returns a task handle, which has no structuredContent, and the SDK
  // rejects any result of a tool with an outputSchema that lacks one
  // (see the comment at the top of src/tools/generate-sales-report.ts).
  const NO_OUTPUT_SCHEMA = new Set(["generate_sales_report"]);

  it("every tool has an object input schema and, unless it is a task tool, an output schema", () => {
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      if (NO_OUTPUT_SCHEMA.has(tool.name)) continue;
      expect(tool.outputSchema?.type, `${tool.name} has no output schema`).toBe("object");
    }
  });

  it("no tool takes a company or user id as input", () => {
    for (const tool of tools) {
      expect(propertyNames(tool.inputSchema).filter((name) => TENANT_FIELD.test(name)), tool.name).toEqual([]);
    }
  });

  it("every tool sets all four annotations, and they agree with each other", () => {
    for (const tool of tools) {
      const a = tool.annotations ?? {};
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        expect(typeof a[hint], `${tool.name}.${hint}`).toBe("boolean");
      }
      if (a.readOnlyHint) expect(a.destructiveHint, `${tool.name} is read-only but marked destructive`).toBe(false);
    }
  });

  // Every destructive tool asks the user first (step 16). The reverse need not
  // hold: bulk_import_orders adds orders (not destructive) but still confirms,
  // because one call can write hundreds of rows.
  it("tools named to read are marked read-only; every destructive tool asks for confirmation", () => {
    for (const tool of tools) {
      if (READ_PREFIX.test(tool.name)) expect(tool.annotations?.readOnlyHint, `${tool.name} reads but isn't read-only`).toBe(true);
      if (tool.annotations?.destructiveHint) {
        expect(Object.keys(tool.inputSchema.properties ?? {}), `${tool.name} is destructive but takes no confirmation`).toContain("confirmation_token");
      }
    }
  });

  // A reworded description can make the model stop choosing a tool, with every
  // other test still green. This snapshot makes that change visible in review:
  // when it fails on purpose, update it (npx vitest run -u) and re-run the evals
  // (npm run evals) before you commit.
  it("names, descriptions and annotations match the reviewed snapshot", () => {
    const surface = [...tools]
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((t) => ({ name: t.name, description: t.description, annotations: t.annotations, inputs: Object.keys(t.inputSchema.properties ?? {}).sort() }));
    expect(surface).toMatchSnapshot();
  });
});
