export type Note = {
  id: string;
  text: string;
  createdAt: string;
};

// The notes live in Workers KV, not in module memory, so every copy of the Worker sees the same data.
// Keys look like "note:<id>". KV is eventually consistent: a new note can take up to a minute to appear everywhere.
const KEY_PREFIX = "note:";

export async function saveNote(kv: KVNamespace, note: Note): Promise<void> {
  await kv.put(KEY_PREFIX + note.id, JSON.stringify(note));
}

export async function loadNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const raw = await kv.get(KEY_PREFIX + id, "json");
  return raw as Note | null;
}

export async function deleteNote(kv: KVNamespace, id: string): Promise<void> {
  await kv.delete(KEY_PREFIX + id);
}

export async function listNoteKeys(kv: KVNamespace): Promise<string[]> {
  const result = await kv.list({ prefix: KEY_PREFIX });
  return result.keys.map((k) => k.name.slice(KEY_PREFIX.length));
}