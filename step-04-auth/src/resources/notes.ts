import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { getNote, listNotes, noteIdSchema, type Note, type NoteOwner } from "../notes/store";

/**
 * Each note is also a resource at note://{id}. A resource is data the host app
 * (or the user, through the app's menu) chooses to attach to the conversation,
 * whereas a tool is something the model chooses to call. Same notes, different
 * person in control.
 */

// resources/list in this SDK does not page through a template's list callback,
// so we return at most this many notes. list_notes (a tool) can page through all of them.
const RESOURCE_LIST_MAX = 100;

export const noteUri = (id: string) => `note://${id}`;

/** The note as Markdown: what the host attaches to the conversation. */
function noteAsMarkdown(note: Note): string {
  return `# ${note.title}\n\nTag: ${note.tag}\nCreated: ${note.createdAt}\n\n${note.body}\n`;
}

// Lists and reads only the caller's own notes, exactly like the tools.
export function registerNoteResources(server: McpServer, kv: KVNamespace, owner: NoteOwner): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // Called by resources/list, so hosts can show the notes in a picker.
      list: async () => {
        const { notes } = await listNotes(kv, owner, { limit: RESOURCE_LIST_MAX });
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            title: n.title,
            description: `${n.tag} note, created ${n.createdAt}`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One saved account note (title, tag, created time and body) as Markdown. The id is a note id from list_notes.",
      mimeType: "text/markdown",
      // Notes change whenever someone saves or deletes one, so never cache a read.
      // "private" because from step 4 each note belongs to one user: a shared
      // cache must never hand one user's note to another.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, { id }) => {
      // Never trust the URI: it comes from the client. Check it is one of our ids
      // before it gets anywhere near a KV key.
      const parsed = noteIdSchema.safeParse(typeof id === "string" ? id : "");
      const note = parsed.success ? await getNote(kv, owner, parsed.data) : null;
      // The 2026-07-28 spec: a missing resource is error -32602 with the uri in
      // its data, never an empty contents array. ResourceNotFoundError does both.
      if (!note) throw new ResourceNotFoundError(uri.href);
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteAsMarkdown(note) }],
      };
    },
  );
}
