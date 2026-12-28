import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, noteIdSchema, type NoteOwner } from "../notes/store";
import { toolError, withErrorHandling } from "./errors";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
  id: z.string(),
  deleted: z.literal(true),
});

// Can only delete the caller's own notes: the key is built from their verified IDs.
export function registerDeleteNote(server: McpServer, kv: KVNamespace, owner: NoteOwner, onNotesChanged: () => void): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its id. Use this only when the user clearly asks to delete or remove a specific note. If you only know its title or topic, call list_notes first to find the id. There is no undo.",
      inputSchema,
      outputSchema,
      // Destroys data, so hosts should ask the user first. Deleting twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("delete_note", async ({ id }: z.infer<typeof inputSchema>) => {
      const deleted = await deleteNote(kv, owner, id);
      if (!deleted) {
        // Say plainly that nothing changed, so the model doesn't tell the user it deleted something.
        return toolError(
          `No note has the id ${id}, so nothing was deleted. Call list_notes to see the notes that exist and their ids.`,
        );
      }
      // Only after a real delete: if nothing changed, there is nothing to announce.
      onNotesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    }),
  );
}
