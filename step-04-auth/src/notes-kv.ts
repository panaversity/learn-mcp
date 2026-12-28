import { env } from "cloudflare:workers";
import { NoteSchema, type Note } from "./notes.js";
import { tenantNoteKey, tenantNotePrefix, type TenantContext } from "./tenant/tenant.js";

export class NoteStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoteStoreError";
  }
}

export function getNotesKv(): KVNamespace {
  return env.NOTES;
}

export async function readNote(kv: KVNamespace, ctx: TenantContext, noteId: string): Promise<Note | null> {
  const raw = await kv.get(tenantNoteKey(ctx, noteId));
  if (raw === null) return null;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new NoteStoreError(`Stored note ${noteId} is not valid JSON.`);
  }

  const parsed = NoteSchema.safeParse(parsedJson);
  if (!parsed.success) throw new NoteStoreError(`Stored note ${noteId} does not match the note schema.`);
  if (parsed.data.note_id !== noteId) throw new NoteStoreError(`Stored note ${noteId} has mismatched note_id.`);
  return parsed.data;
}

export async function writeNote(kv: KVNamespace, ctx: TenantContext, note: Note): Promise<void> {
  await kv.put(tenantNoteKey(ctx, note.note_id), JSON.stringify(note));
}

export async function deleteNote(kv: KVNamespace, ctx: TenantContext, noteId: string): Promise<void> {
  await kv.delete(tenantNoteKey(ctx, noteId));
}

export interface ListedNotes {
  notes: Note[];
  next_cursor: string | null;
  list_complete: boolean;
}

export async function listNotes(kv: KVNamespace, ctx: TenantContext, limit: number, cursor?: string): Promise<ListedNotes> {
  const prefix = tenantNotePrefix(ctx);
  const listed = await kv.list({
    prefix,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
  });

  const notes: Note[] = [];
  for (const key of listed.keys) {
    const noteId = key.name.slice(prefix.length);
    const note = await readNote(kv, ctx, noteId);
    if (note !== null) notes.push(note);
  }

  return {
    notes,
    next_cursor: listed.list_complete ? null : (listed.cursor ?? null),
    list_complete: listed.list_complete,
  };
}
