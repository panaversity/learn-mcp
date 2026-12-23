import { z } from "zod";

/**
 * All KV access for notes lives here, so the tools never build keys themselves.
 *
 * From step 4 every note belongs to one user in one company, and its key says so:
 *   org:<orgId>:user:<userId>:note:<noteId>
 * Every read, list and delete builds its key from the caller's verified IDs
 * (never from tool input), so one user can't even name another user's note,
 * and list_notes only ever scans the caller's own prefix.
 */

/** Whose notes these are: the verified caller's company and user (see auth/caller.ts). */
export type NoteOwner = { orgId: string; userId: string };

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

// Better Auth IDs are letters and digits. Refusing anything else means an ID can
// never contain a ":" and so can never reach into another prefix.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The key prefix of one user's notes in one company. Built by the tenant-aware helper, nowhere else. */
function prefixFor(owner: NoteOwner): string {
  if (!SAFE_ID.test(owner.orgId) || !SAFE_ID.test(owner.userId)) {
    throw new Error("Refusing to build a notes key from an unexpected company or user ID.");
  }
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}
const keyFor = (owner: NoteOwner, id: string) => `${prefixFor(owner)}${id}`;

export async function createNote(
  kv: KVNamespace,
  owner: NoteOwner,
  input: { title: string; body: string; tag: NoteTag },
): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() };
  const summary: NoteSummary = { id: note.id, title: note.title, tag: note.tag, createdAt: note.createdAt };
  // The summary rides along as metadata (max 1 KB), so listing needs no extra reads.
  await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(owner, id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  owner: NoteOwner,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix: prefixFor(owner), limit: options.limit, cursor: options.cursor });
  const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

/** Returns false when there was no such note, so the tool can say so. */
export async function deleteNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(owner, id));
  if (existing === null) return false;
  await kv.delete(keyFor(owner, id));
  return true;
}
