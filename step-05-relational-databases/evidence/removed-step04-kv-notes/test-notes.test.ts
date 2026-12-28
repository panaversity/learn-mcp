import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { listNotes, readNote, writeNote, deleteNote } from "../src/notes-kv.js";
import { tenantNoteKey, type TenantContext } from "../src/tenant/tenant.js";
import type { Note } from "../src/notes.js";

const a: TenantContext = { userId: "user-a", orgId: "org-a", role: "member" };
const b: TenantContext = { userId: "user-b", orgId: "org-a", role: "member" };
const otherOrg: TenantContext = { userId: "user-a", orgId: "org-b", role: "admin" };
const id = "18793f48-fcf2-4c57-ac81-5f99b3991535";
function note(owner: TenantContext, title = "private", content = "secret"): Note { return { note_id: id, title, content, tags: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; }

beforeEach(async () => { const listed = await env.NOTES.list({ prefix: "org:" }); for (const k of listed.keys) await env.NOTES.delete(k.name); });

describe("tenant-isolated KV notes", () => {
  it("uses org:<orgId>:user:<userId>:note:<noteId> and never crosses user/org boundaries", async () => {
    const n = note(a);
    await writeNote(env.NOTES, a, n);
    expect(tenantNoteKey(a, id)).toBe(`org:org-a:user:user-a:note:${id}`);
    expect(await readNote(env.NOTES, a, id)).toEqual(n);
    expect(await readNote(env.NOTES, b, id)).toBeNull();
    expect(await readNote(env.NOTES, otherOrg, id)).toBeNull();
    expect((await listNotes(env.NOTES, a, 50)).notes).toEqual([n]);
    expect((await listNotes(env.NOTES, b, 50)).notes).toEqual([]);
    expect((await listNotes(env.NOTES, otherOrg, 50)).notes).toEqual([]);
  });
  it("delete only affects caller's key", async () => { const n = note(a); await writeNote(env.NOTES, a, n); await writeNote(env.NOTES, b, note(b, "other", "other")); await deleteNote(env.NOTES, a, id); expect(await readNote(env.NOTES, a, id)).toBeNull(); expect(await readNote(env.NOTES, b, id)).not.toBeNull(); });
});
