import { z } from "zod";

/**
 * All KV access for notes lives here, so the tools never build keys themselves.
 * (From step 4 the keys will also carry the user, and from step 7 the company.)
 */

// Kinds of note a sales rep writes. An enum keeps the model from inventing tags.
export const NOTE_TAGS = ["call", "meeting", "follow_up", "general"] as const;
export const noteTagSchema = z.enum(NOTE_TAGS);
export type NoteTag = z.infer<typeof noteTagSchema>;

// Note ids are UUIDs we generate, so the schema can reject anything else.
export const noteIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Must be a note id returned by list_notes or create_note.")
  .describe("The note's id, as returned by list_notes or create_note.");

export const TITLE_MAX = 120;
export const BODY_MAX = 4000;

export type Note = {
  id: string;
  title: string;
  body: string;
  tag: NoteTag;
  createdAt: string;
};

/** What list_notes shows: everything but the body, stored as KV metadata. */
export type NoteSummary = Omit<Note, "body">;

const PREFIX = "note:";
const keyFor = (id: string) => `${PREFIX}${id}`;

export async function createNote(
  kv: KVNamespace,
  input: { title: string; body: string; tag: NoteTag },
): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() };
  const summary: NoteSummary = { id: note.id, title: note.title, tag: note.tag, createdAt: note.createdAt };
  // The summary rides along as metadata (max 1 KB), so listing needs no extra reads.
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix: PREFIX, limit: options.limit, cursor: options.cursor });
  const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

/** Returns false when there was no such note, so the tool can say so. */
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}
