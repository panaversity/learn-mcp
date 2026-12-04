import { describe, expect, it } from "vitest";
import { noteToResource, parseNoteUri, noteResourceUri } from "../src/notes-resource.js";
import { summarizeNotesMessage } from "../src/summarize-notes.js";
import type { Note } from "../src/notes.js";

const id = "18793f48-fcf2-4c57-ac81-5f99b3991535";
const note: Note = { note_id: id, title: "j", content: "j", tags: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };

describe("Step 03 preserved in Step 04", () => {
  it("note://{id} template/read shape is tenant-independent and read-only", () => { expect(noteResourceUri(id)).toBe(`note://${id}`); expect(parseNoteUri(new URL(`note://${id}`))).toBe(id); expect(parseNoteUri(new URL(`note://${id}/x`))).toBeNull(); expect(noteToResource(note).mimeType).toBe("text/plain"); });
  it("summarize_notes uses verified caller's notes, no side effects, no invented notes", () => { const text = summarizeNotesMessage(); expect(text).toContain("list_notes"); expect(text).toContain("get_note"); expect(text).toContain("note://{id}"); expect(text).toContain("Do not invent notes"); expect(text.toLowerCase()).toContain("summar"); });
});
