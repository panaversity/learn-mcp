import { z } from "zod";

export const NOTE_PREFIX = "note:";
export const NOTE_ID_MAX_LENGTH = 36;

export const NoteIdSchema = z.uuid().describe("Server-generated note UUID.");
export const NoteTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("Short note title. Trimmed; required.");
export const NoteContentSchema = z.string().max(10_000).describe("Note body. Required; may be empty; maximum 10,000 characters.");
export const NoteTagsSchema = z
  .array(z.string().trim().min(1).max(50))
  .max(20)
  .describe("Optional tags. Maximum 20; each non-empty after trim; maximum 50 characters each.");

export const CreateNoteInput = z
  .object({
    title: NoteTitleSchema,
    content: NoteContentSchema,
    tags: NoteTagsSchema.optional().default([]),
  })
  .strict();

export const GetNoteInput = z.object({ note_id: NoteIdSchema }).strict();
export const DeleteNoteInput = z.object({ note_id: NoteIdSchema }).strict();

export const ListNotesInput = z
  .object({
    limit: z.number().int().min(1).max(100).default(50).describe("Maximum notes to return. 1-100; default 50."),
    cursor: z.string().min(1).optional().describe("Opaque cursor from a previous list_notes result."),
  })
  .strict();

export const NoteSchema = z
  .object({
    note_id: NoteIdSchema,
    title: NoteTitleSchema,
    content: NoteContentSchema,
    tags: NoteTagsSchema,
    created_at: z.string().describe("ISO 8601 creation timestamp."),
    updated_at: z.string().describe("ISO 8601 last-update timestamp."),
  })
  .strict();

export const NoteOutput = z.object({ note: NoteSchema }).strict();
export const DeleteNoteOutput = z.object({ deleted: z.boolean(), note_id: NoteIdSchema }).strict();

export const ListNotesOutput = z
  .object({
    notes: z.array(NoteSchema),
    count: z.number().int().min(0),
    next_cursor: z.string().nullable(),
    list_complete: z.boolean(),
  })
  .strict();

export type Note = z.infer<typeof NoteSchema>;
export type CreateNoteInput = z.infer<typeof CreateNoteInput>;
export type ListNotesInput = z.infer<typeof ListNotesInput>;

export function noteKey(noteId: string): string {
  return `${NOTE_PREFIX}${noteId}`;
}
