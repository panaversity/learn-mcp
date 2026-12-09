import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { BODY_MAX, createNote, noteTagSchema, TITLE_MAX, type NoteOwner } from "../notes/store";
import { withErrorHandling } from "./errors";

// The messages below reach the model when its input breaks a rule, so each one
// names the field and says how to fix the call.
const inputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "title is required and can't be blank.")
    .max(TITLE_MAX, `title must be at most ${TITLE_MAX} characters: shorten it and put the details in body.`)
    .describe(`A short title naming the customer and topic, at most ${TITLE_MAX} characters, for example "Karachi Foods: price list request".`),
  body: z
    .string()
    .trim()
    .min(1, "body is required and can't be blank.")
    .max(BODY_MAX, `body must be at most ${BODY_MAX} characters: split a longer note into several notes.`)
    .describe(`The note itself, at most ${BODY_MAX} characters, for example "Called Ali. Wants the new price list by Friday."`),
  tag: noteTagSchema
    .default("general")
    .describe("What kind of note this is: call, meeting, follow_up (something to do later) or general. Defaults to general."),
});

const outputSchema = z.object({
  id: z.string().describe("The new note's id, for get_note or delete_note."),
  title: z.string(),
  tag: noteTagSchema,
  createdAt: z.string().describe("ISO 8601 timestamp in UTC."),
});

// `owner` is the verified caller: the note is saved under their company and user, never anyone else's.
export function registerCreateNote(server: McpServer, kv: KVNamespace, owner: NoteOwner, onNotesChanged: () => void): void {
  server.registerTool(
    "create_note",
    {
      title: "Save a note",
      description:
        "Save a new account note with a title, a body and a tag. Use this when the user asks to note, record, log or remember something about a customer, call or meeting. Each call creates a separate note; it cannot edit an existing one.",
      inputSchema,
      outputSchema,
      // Adds data but never overwrites it. Not idempotent: calling twice makes two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    withErrorHandling("create_note", async ({ title, body, tag }: z.infer<typeof inputSchema>) => {
      const note = await createNote(kv, owner, { title, body, tag });
      // A new note means a new note:// resource, so tell listening clients to re-list.
      onNotesChanged();
      const output = { id: note.id, title: note.title, tag: note.tag, createdAt: note.createdAt };
      return {
        content: [{ type: "text", text: `Saved note "${note.title}" [${note.tag}] with id ${note.id}.` }],
        structuredContent: output,
      };
    }),
  );
}
