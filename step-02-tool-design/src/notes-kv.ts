import { env } from "cloudflare:workers";
import { NOTE_PREFIX, NoteSchema, noteKey, type Note } from "./notes.js";

export class NoteStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoteStoreError";
  }
}

export function getNotesKv(): KVNamespace {
  return env.NOTES;
}

export async function readNote(kv: KVNamespace, noteId: string): Promise<Note | null> {
  const raw = await kv.get(noteKey(noteId));
  if (raw === null) return null;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new NoteStoreError(`Stored note ${noteId} is not valid JSON.`);
  }

  const parsed = NoteSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new NoteStoreError(`Stored note ${noteId} does not match the note schema.`);
  }
  return parsed.data;
}

export async function writeNote(kv: KVNamespace, note: Note): Promise<void> {
  await kv.put(noteKey(note.note_id), JSON.stringify(note));
}

export async function deleteNote(kv: KVNamespace, noteId: string): Promise<void> {
  await kv.delete(noteKey(noteId));
}

export interface ListedNotes {
  notes: Note[];
  next_cursor: string | null;
  list_complete: boolean;
}

export async function listNotes(kv: KVNamespace, limit: number, cursor?: string): Promise<ListedNotes> {
  const listed = await kv.list({
    prefix: NOTE_PREFIX,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
  });

  const notes: Note[] = [];
  for (const key of listed.keys) {
    const noteId = key.name.slice(NOTE_PREFIX.length);
    const note = await readNote(kv, noteId);
    if (note !== null) notes.push(note);
  }

  return {
    notes,
    next_cursor: listed.list_complete ? null : (listed.cursor ?? null),
    list_complete: listed.list_complete,
  };
}
