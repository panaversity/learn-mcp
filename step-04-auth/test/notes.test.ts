import { describe, expect, it } from "vitest";
import { deleteNote, getNote, listNotes, noteKey, putNote } from "../src/notes";
import type { Note } from "../src/notes";

/**
 * The isolation rule of this step, tested without a Worker: two people who
 * share a KV namespace still cannot see each other's notes, because the key
 * carries the company and the user.
 */

function fakeKV(): KVNamespace {
  const store = new Map<string, string>();

  return {
    get: async (key: string) => {
      const value = store.get(key);
      return value === undefined ? null : JSON.parse(value);
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async ({ prefix = "" }: { prefix?: string } = {}) => {
      const keys = [...store.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true, cursor: "" };
    },
  } as unknown as KVNamespace;
}

const taha = { orgId: "org_stockroom", userId: "user_taha" };
const ali = { orgId: "org_stockroom", userId: "user_ali" };
const otherCompany = { orgId: "org_other", userId: "user_taha" };

const note = (id: string, title: string): Note => ({
  id,
  title,
  body: `${title} body`,
  createdAt: "2026-11-28T10:00:00.000Z",
});

describe("per-user notes", () => {
  it("puts the company and the user in every key", () => {
    expect(noteKey(taha, "abc")).toBe("org:org_stockroom:user:user_taha:note:abc");
  });

  it("lists only the caller's own notes", async () => {
    const kv = fakeKV();
    await putNote(kv, taha, note("taha-1", "Karachi Foods price list"));
    await putNote(kv, ali, note("ali-1", "Ali's own note"));
    await putNote(kv, otherCompany, note("other-1", "Same person, other company"));

    expect((await listNotes(kv, taha)).map((entry) => entry.id)).toEqual(["taha-1"]);
    expect((await listNotes(kv, ali)).map((entry) => entry.id)).toEqual(["ali-1"]);
  });

  it("cannot read or delete someone else's note with a known id", async () => {
    const kv = fakeKV();
    await putNote(kv, taha, note("taha-1", "Karachi Foods price list"));

    expect(await getNote(kv, ali, "taha-1")).toBeNull();
    expect(await deleteNote(kv, ali, "taha-1")).toBeNull();
    // The owner still has it, which is what makes the attempt a no-op.
    expect((await getNote(kv, taha, "taha-1"))?.id).toBe("taha-1");
  });

  it("keeps the same person's notes apart across companies", async () => {
    const kv = fakeKV();
    await putNote(kv, taha, note("taha-1", "Stockroom note"));

    expect(await getNote(kv, otherCompany, "taha-1")).toBeNull();
  });
});
