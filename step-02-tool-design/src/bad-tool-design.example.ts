import { z } from "zod";

// DELIBERATELY BAD EXAMPLE. Not registered as an MCP tool.
// Vague name, no useful description, loose schema, no output schema, no annotations.
export const badToolDesignExample = {
  name: "note",
  title: "",
  description: "",
  inputSchema: z.looseObject({}),
} as const;
