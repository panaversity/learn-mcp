import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote, noteIdSchema, noteTagSchema, type NoteOwner } from "../notes/store";
import { toolError, withErrorHandling } from "./errors";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tag: noteTagSchema,
  createdAt: z.string().describe("ISO 8601 timestamp in UTC."),
});

// Only finds the caller's own notes: another user's note id simply isn't found.
export function registerGetNote(server: McpServer, kv: KVNamespace, owner: NoteOwner): void {
  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Return one note in full (title, body, tag, created time) by its id. Use this when the user wants to read or quote a specific note. If you only know the note's title or topic, call list_notes first to find its id.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("get_note", async ({ id }: z.infer<typeof inputSchema>) => {
      const note = await getNote(kv, owner, id);
      if (!note) {
        // Recoverable: the model can look the id up and try again. A note
        // created in the last minute may also not have reached this region yet.
        return toolError(
          `No note has the id ${id}. Call list_notes to see the notes that exist and their ids. If the note was created less than a minute ago, it may not be visible yet: try again shortly.`,
        );
      }
      return {
        content: [{ type: "text", text: `${note.title} [${note.tag}], ${note.createdAt}\n\n${note.body}` }],
        structuredContent: note,
      };
    }),
  );
}
