import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listNotes, noteTagSchema, type NoteOwner } from "../notes/store";
import { toolError, withErrorHandling } from "./errors";

const inputSchema = z.object({
  limit: z
    .number()
    .int("limit must be a whole number.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50: use nextCursor to page through more notes.")
    .default(20)
    .describe("How many notes to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe("Leave out for the first page. To get the next page, pass the nextCursor from the previous list_notes result."),
});

const outputSchema = z.object({
  notes: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        tag: noteTagSchema,
        createdAt: z.string().describe("ISO 8601 timestamp in UTC."),
      }),
    )
    .describe("Note summaries. Bodies are not included; use get_note for that."),
  nextCursor: z.string().optional().describe("Present only when more notes exist."),
});

// Lists only the caller's prefix (org:<orgId>:user:<userId>:note:), so other users' notes never appear.
export function registerListNotes(server: McpServer, kv: KVNamespace, owner: NoteOwner): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List the signed-in user's saved account notes as summaries (id, title, tag, created time), one page at a time. Use this when the user wants to see, browse or find their notes, or when you need a note's id and don't have it. It does not return note bodies: use get_note to read one note in full.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("list_notes", async ({ limit, cursor }: z.infer<typeof inputSchema>) => {
      let output: Awaited<ReturnType<typeof listNotes>>;
      try {
        output = await listNotes(kv, owner, { limit, cursor });
      } catch (error) {
        // KV rejects a cursor it didn't issue (or one that has expired). Only
        // the cursor is at fault, so tell the model to start again without it.
        if (cursor) {
          return toolError("That cursor is not valid or has expired. Call list_notes again without a cursor to start from the first page.");
        }
        throw error; // Anything else is a storage problem: withErrorHandling reports it.
      }

      if (output.notes.length === 0) {
        // With a cursor, an empty page means the end of the list, not "no notes at all".
        const text = cursor ? "There are no more notes after this point." : "There are no notes yet.";
        return { content: [{ type: "text", text }], structuredContent: output };
      }

      const lines = output.notes.map((n) => `- ${n.title} [${n.tag}] (id ${n.id})`);
      const more = output.nextCursor ? "\nMore notes exist: call list_notes again with the nextCursor." : "";
      return {
        content: [{ type: "text", text: `${output.notes.length} note(s):\n${lines.join("\n")}${more}` }],
        structuredContent: output,
      };
    }),
  );
}
