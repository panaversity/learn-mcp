import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const noteSchema = z.object({
        id: z.string(),
        title: z.string(),
        content: z.string(),
        createdAt: z.string(),
        updatedAt: z.string(),
});

type Note = z.infer<typeof noteSchema>;

const noteSummarySchema = z.object({
        id: z.string(),
        title: z.string(),
        createdAt: z.string(),
        updatedAt: z.string(),
});

const listNotesInputSchema = z.object({
        limit: z.number().int().min(1).max(100).default(20),
        cursor: z.string().optional().describe("Pagination cursor returned by the previous list_notes call."),
});

const listNotesOutputSchema = z.object({
        notes: z.array(noteSummarySchema),
        count: z.number().int(),
        nextCursor: z.string().nullable(),
});

const getNoteInputSchema = z.object({
        id: z.string().min(1).max(100).describe("The ID of the note to retrieve."),
});

const getNoteOutputSchema = z.object({
        note: noteSchema,
});

const createNoteInputSchema = z.object({
        title: z.string().trim().min(1).max(120).describe("A short note title."),
        content: z.string().trim().min(1).max(10000).describe("The note content."),
});

const createNoteOutputSchema = z.object({
        note: noteSchema,
});

const deleteNoteInputSchema = z.object({
        id: z.string().min(1).max(100).describe("The ID of the note to delete."),
});

const deleteNoteOutputSchema = z.object({
        id: z.string(),
        deleted: z.boolean(),
});

function createServer(env: Env) {
	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "1.0.0",
	});

	server.registerTool(
        "list_notes",
        {
                title: "List notes",
                description: "List saved note summaries. Use the returned nextCursor to retrieve the next page. Use get_note when you need a note's full content.",
                inputSchema: listNotesInputSchema,
                outputSchema: listNotesOutputSchema,
                annotations: {
                        readOnlyHint: true,
                        destructiveHint: false,
                        idempotentHint: true,
                        openWorldHint: false,
                },
        },
        async ({ limit, cursor }) => {
                try {
                        const result = await env.NOTES.list({
                                prefix: "note:",
                                limit,
                                ...(cursor ? { cursor } : {}),
                        });

                        const notes = await Promise.all(
                                result.keys.map(({ name }) =>
                                        env.NOTES.get<Note>(name, "json"),
                                ),
                        );

                        const savedNotes = notes
                                .filter(
                                        (note): note is NonNullable<typeof note> =>
                                                note !== null,
                                )
                                .map(({ id, title, createdAt, updatedAt }) => ({
                                        id,
                                        title,
                                        createdAt,
                                        updatedAt,
                                }));

                        return {
                                content: [{
                                        type: "text",
                                        text: savedNotes.length
                                                ? `Found ${savedNotes.length} note(s):\n${savedNotes.map((note) => `- ${note.title} (ID: ${note.id})`).join("\n")}${result.list_complete ? "" : "\nMore notes are available. Use the nextCursor to retrieve the next page."}`
                                                : "No notes found.",
                                }],
                                structuredContent: {
                                        notes: savedNotes,
                                        count: savedNotes.length,
                                        nextCursor: result.list_complete
                                                ? null
                                                : result.cursor,
                                },
                        };
                } catch {
                        return {
                                isError: true,
                                content: [{
                                        type: "text",
                                        text: "Could not list notes. Please try again.",
                                }],
                        };
                }
        },
);

server.registerTool(
        "get_note",
        {
                title: "Get note",
                description: "Use this tool when the user asks to read, open, view, or show the full content of a specific saved note. Requires the note ID.",
                inputSchema: getNoteInputSchema,
                outputSchema: getNoteOutputSchema,
                annotations: {
                        readOnlyHint: true,
                        destructiveHint: false,
                        idempotentHint: true,
                        openWorldHint: false,
                },
        },
        async ({ id }) => {
                try {
                        const note = await env.NOTES.get<Note>(`note:${id}`, "json");

                        if (!note) {
                                return {
                                        isError: true,
                                        content: [{
                                                type: "text",
                                                text: `No note found with ID "${id}". Use list_notes to find valid note IDs.`,
                                        }],
                                };
                        }

                        return {
                                content: [{
                                        type: "text",
                                        text: `Title: ${note.title}\nID: ${note.id}\n\nContent:\n${note.content}`,
                                }],
                                structuredContent: { note },
                        };
                } catch {
                        return {
                                isError: true,
                                content: [{
                                        type: "text",
                                        text: "Could not retrieve this note. Please try again.",
                                }],
                        };
                }
        },
);

server.registerTool(
        "create_note",
        {
                title: "Create note",
                description: "Use this tool when the user asks to save, write, add, or create a new note. Requires a title and content.",
                inputSchema: createNoteInputSchema,
                outputSchema: createNoteOutputSchema,
                annotations: {
                        readOnlyHint: false,
                        destructiveHint: false,
                        idempotentHint: false,
                        openWorldHint: false,
                },
        },
        async ({ title, content }) => {
                try {
                        const now = new Date().toISOString();
                        const note: Note = {
                                id: crypto.randomUUID(),
                                title,
                                content,
                                createdAt: now,
                                updatedAt: now,
                        };

                        await env.NOTES.put(
                                `note:${note.id}`,
                                JSON.stringify(note),
                        );

                        return {
                                content: [{
                                        type: "text",
                                        text: `Note "${note.title}" created successfully. ID: ${note.id}`,
                                }],
                                structuredContent: { note },
                        };
                } catch {
                        return {
                                isError: true,
                                content: [{
                                        type: "text",
                                        text: "Could not create the note. Please try again.",
                                }],
                        };
                }
        },
);

server.registerTool(
        "delete_note",
        {
                title: "Delete note",
                description: "Use this tool when the user explicitly asks to delete or remove a saved note. Requires its note ID and permanently deletes it.",
                inputSchema: deleteNoteInputSchema,
                outputSchema: deleteNoteOutputSchema,
                annotations: {
                        readOnlyHint: false,
                        destructiveHint: true,
                        idempotentHint: true,
                        openWorldHint: false,
                },
        },
        async ({ id }) => {
                try {
                        const key = `note:${id}`;
                        const note = await env.NOTES.get<Note>(key, "json");

                        if (!note) {
                                return {
                                        isError: true,
                                        content: [{
                                                type: "text",
                                                text: `No note found with ID "${id}". Nothing was deleted. Use list_notes to find valid note IDs.`,
                                        }],
                                };
                        }

                        await env.NOTES.delete(key);

                        return {
                                content: [{
                                        type: "text",
                                        text: `Note "${note.title}" deleted successfully.`,
                                }],
                                structuredContent: {
                                        id,
                                        deleted: true,
                                },
                        };
                } catch {
                        return {
                                isError: true,
                                content: [{
                                        type: "text",
                                        text: "Could not delete the note. Please try again.",
                                }],
                        };
                }
        },
);

return server;
}

type FetchContext = ExecutionContext;

export default {
        fetch(request: Request, env: Env, ctx: FetchContext) {
                const mcpHandler = createMcpHandler(
                        () => createServer(env),
                        { route: "/mcp" },
                );

                return mcpHandler(request, env, ctx);
        },
};

