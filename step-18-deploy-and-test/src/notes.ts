/**
 * Notes stay in Workers KV, but every key now starts with the company and the
 * user, so a list only ever sees the caller's own notes:
 *
 *   org:<orgId>:user:<userId>:note:<noteId>
 *
 * Prefixing instead of filtering matters: KV can list by prefix, so another
 * user's notes are never read at all.
 */
export type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
};

export type NoteOwner = {
  orgId: string;
  userId: string;
};

const NOTE_URI_PREFIX = "note://";
const PREVIEW_LENGTH = 120;
// KV lists at most 1000 keys per call; notes are a small demo, so one page is
// enough and the limit keeps the reading work bounded.
const MAX_NOTES = 200;

export const notePrefix = (owner: NoteOwner): string =>
  `org:${owner.orgId}:user:${owner.userId}:note:`;

export const noteKey = (owner: NoteOwner, id: string): string => `${notePrefix(owner)}${id}`;

/** Resources address a note by id alone; the token decides whose notes those are. */
export const noteUri = (id: string): string => `${NOTE_URI_PREFIX}${id}`;

export const preview = (body: string): string =>
  body.length <= PREVIEW_LENGTH ? body : `${body.slice(0, PREVIEW_LENGTH - 1)}…`;

export async function getNote(
  kv: KVNamespace,
  owner: NoteOwner,
  id: string,
): Promise<Note | null> {
  return await kv.get<Note>(noteKey(owner, id), "json");
}

export async function putNote(kv: KVNamespace, owner: NoteOwner, note: Note): Promise<void> {
  await kv.put(noteKey(owner, note.id), JSON.stringify(note));
}

export async function deleteNote(
  kv: KVNamespace,
  owner: NoteOwner,
  id: string,
): Promise<Note | null> {
  const note = await getNote(kv, owner, id);
  if (!note) return null;
  await kv.delete(noteKey(owner, id));
  return note;
}

/** Newest first, because a sales rep wants the last call they logged on top. */
export async function listNotes(kv: KVNamespace, owner: NoteOwner): Promise<Note[]> {
  const listed = await kv.list({ prefix: notePrefix(owner), limit: MAX_NOTES });
  const notes = await Promise.all(
    listed.keys.map((key) => kv.get<Note>(key.name, "json")),
  );

  return notes
    .filter((note): note is Note => note !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
