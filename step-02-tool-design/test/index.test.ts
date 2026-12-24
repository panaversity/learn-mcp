import { SELF, reset } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";

type ToolResult = {
        content?: { type: string; text?: string }[];
        structuredContent?: Record<string, unknown>;
        isError?: boolean;
};

type JsonRpcResponse = {
        id?: string | number;
        result?: ToolResult;
        error?: { code: number; message: string };
};

function parseResponses(body: string): JsonRpcResponse[] {
        const trimmed = body.trim();

        if (trimmed.startsWith("{")) {
                return [JSON.parse(trimmed) as JsonRpcResponse];
        }

        return trimmed
                .split("\n")
                .filter((line) => line.startsWith("data: "))
                .map((line) => line.slice("data: ".length).trim())
                .filter(Boolean)
                .map((line) => JSON.parse(line) as JsonRpcResponse);
}

async function callTool(
        name: string,
        args: Record<string, unknown>,
        id: number,
): Promise<ToolResult> {
        const response = await SELF.fetch("http://localhost/mcp", {
                method: "POST",
                headers: {
                        host: "localhost",
                        "content-type": "application/json",
                        accept: "application/json, text/event-stream",
                },
                body: JSON.stringify({
                        jsonrpc: "2.0",
                        id,
                        method: "tools/call",
                        params: { name, arguments: args },
                }),
        });

        const body = await response.text();
        expect(response.status).toBe(200);
        const message = parseResponses(body).find(
                (candidate) => candidate.id === id,
        );

        expect(message, body).toBeDefined();
        expect(message?.error, body).toBeUndefined();
        expect(message?.result, body).toBeDefined();

        return message!.result!;
}

afterEach(async () => {
        await reset();
});

it("supports creating, listing, retrieving and deleting notes", async () => {
        const emptyList = await callTool("list_notes", { limit: 50 }, 1);

        expect(emptyList.isError).not.toBe(true);
        expect(emptyList.structuredContent?.count).toBe(0);

        const created = await callTool(
                "create_note",
                {
                        title: "Test Note",
                        content: "This is a test note.",
                },
                2,
        );

        expect(created.isError).not.toBe(true);

        const note = created.structuredContent?.note as
                | { id: string; title: string; content: string }
                | undefined;

        expect(note).toBeDefined();
        expect(note?.title).toBe("Test Note");
        expect(note?.content).toBe("This is a test note.");

        const retrieved = await callTool(
                "get_note",
                { id: note!.id },
                3,
        );

        expect(retrieved.isError).not.toBe(true);
        expect(retrieved.structuredContent?.note).toMatchObject({
                id: note!.id,
                title: "Test Note",
                content: "This is a test note.",
        });

        const secondCreated = await callTool(
                "create_note",
                {
                        title: "Second Note",
                        content: "This is another test note.",
                },
                7,
        );

        expect(secondCreated.isError).not.toBe(true);

        const firstPage = await callTool("list_notes", { limit: 1 }, 4);

        expect(firstPage.structuredContent?.count).toBe(1);

        const firstPageNotes = firstPage.structuredContent?.notes as
                | { id: string; title: string; content?: string }[]
                | undefined;

        expect(firstPageNotes).toHaveLength(1);
        expect(firstPageNotes?.[0]).not.toHaveProperty("content");

        const nextCursor = firstPage.structuredContent?.nextCursor;
        expect(typeof nextCursor).toBe("string");

        const secondPage = await callTool(
                "list_notes",
                { limit: 1, cursor: nextCursor as string },
                8,
        );

        expect(secondPage.structuredContent?.count).toBe(1);

        const secondPageNotes = secondPage.structuredContent?.notes as
                | { id: string }[]
                | undefined;

        expect(secondPageNotes?.[0].id).not.toBe(firstPageNotes?.[0].id);
        expect(secondPage.structuredContent?.nextCursor).toBeNull();

        const deleted = await callTool(
                "delete_note",
                { id: note!.id },
                5,
        );

        expect(deleted.isError).not.toBe(true);
        expect(deleted.structuredContent?.deleted).toBe(true);

        const missing = await callTool(
                "get_note",
                { id: note!.id },
                6,
        );

        expect(missing.isError).toBe(true);
});
