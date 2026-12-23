import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote, type NoteTag } from "../notes/store";

/**
 * ⚠️ DELIBERATELY BAD. This is create_note designed badly, kept only to compare
 * with src/tools/create-note.ts (see tool-design-comparison.md).
 *
 * It is NOT registered in src/server.ts, so it never reaches Claude or ChatGPT.
 * To watch a model struggle with it, register it temporarily in a local
 * `npm run dev` session, and remove it again before you deploy.
 *
 * What's wrong, on purpose:
 * - Vague name: "note" could mean create, read, list or delete.
 * - No title, no description: the model has to guess what it does and when.
 * - Loose schema: cryptic field names, everything optional, no length limits,
 *   no enum for the type, no .describe() on anything.
 * - No annotations: hosts must assume it could destroy data.
 * - No output schema, and it answers "ok" with no id, so the model can't
 *   refer to the note it just made.
 */
export function registerBadNote(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "note",
    {
      inputSchema: z.object({
        t: z.string().optional(),
        b: z.string().optional(),
        type: z.string().optional(),
      }),
    },
    async ({ t, b, type }) => {
      // Nothing checked the input, so we have to patch it up here, and bad data
      // (an empty note, a made-up tag like "urgent", a 1 MB body) gets saved.
      await createNote(kv, { title: t ?? "", body: b ?? "", tag: (type ?? "general") as NoteTag });
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
