export type Note = {
  id: string;
  text: string;
  createdAt: string;
};

// Notes live in Workers KV. Every key starts with the company and the owner:
//   org:<orgId>:user:<userId>:note:<noteId>
// so a user can only ever reach keys under their own prefix.
const KEY_PREFIX = "note:";

export function noteScope(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:`;
}

export async function saveNote(kv: KVNamespace, scope: string, note: Note): Promise<void> {
  await kv.put(scope + KEY_PREFIX + note.id, JSON.stringify(note));
}

export async function loadNote(kv: KVNamespace, scope: string, id: string): Promise<Note | null> {
  const raw = await kv.get(scope + KEY_PREFIX + id, "json");
  return raw as Note | null;
}

export async function deleteNote(kv: KVNamespace, scope: string, id: string): Promise<void> {
  await kv.delete(scope + KEY_PREFIX + id);
}

export async function listNoteKeys(kv: KVNamespace, scope: string): Promise<string[]> {
  const prefix = scope + KEY_PREFIX;
  const result = await kv.list({ prefix });
  return result.keys.map((k) => k.name.slice(prefix.length));
}