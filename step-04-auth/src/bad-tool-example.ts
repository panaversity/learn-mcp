import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * A deliberately BAD tool design, kept only for comparison. It is never
 * registered on the server; `src/index.ts` has the good version.
 *
 * What makes it bad:
 *
 * 1. `doStuff` says nothing about what it does, so the model cannot tell when
 *    to pick it, or which of several tools it means.
 * 2. There is no description, so the model guesses from the name alone.
 * 3. `data: z.any()` accepts anything: a sentence, a number, five unrelated
 *    fields. Validation cannot fail early, so failures show up as confusing
 *    runtime errors instead of clear schema errors.
 * 4. `action` is a free string, so "delete", "remove" and "del" all arrive and
 *    the tool has to guess which one the model meant; `z.enum` would say.
 * 5. It mixes reading and deleting in one tool, so a host cannot ask for
 *    confirmation on the destructive half: there is no honest annotation.
 * 6. It always answers "ok", so the model never learns whether the call worked,
 *    or what to do differently next time.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "doStuff",
    {
      // No title, no description, and a name that names nothing.
      inputSchema: z.object({
        data: z.any().describe("…"),
        // Free strings where an enum belongs: "delete", "remove" and "del"
        // all arrive, and the tool has to guess.
        action: z.string().optional(),
        kind: z.string().optional(),
      }),
    },
    async () => ({
      content: [{ type: "text", text: "ok" }],
    }),
  );
}
