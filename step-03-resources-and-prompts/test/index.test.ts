import {
	CLIENT_CAPABILITIES_META_KEY,
	InMemoryServerEventBus,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { SELF, reset } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";

type ToolResult = {
	content?: { type: string; text?: string }[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

type JsonRpcResponse = {
	id?: string | number;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

type SseMessage = {
	id?: string | number;
	method?: string;
	result?: unknown;
	params?: { notifications?: Record<string, unknown> };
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

async function callRpc(
	method: string,
	params: Record<string, unknown>,
	id: number,
): Promise<JsonRpcResponse> {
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
			method,
			params,
		}),
	});

	const body = await response.text();
	expect(response.status).toBe(200);
	const message = parseResponses(body).find(
		(candidate) => candidate.id === id,
	);

	expect(message, body).toBeDefined();

	return message!;
}

async function callModernRpc(
	method: string,
	params: Record<string, unknown>,
	id: number,
): Promise<JsonRpcResponse> {
	const response = await SELF.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": method,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
					[CLIENT_CAPABILITIES_META_KEY]: {},
				},
			},
		}),
	});

	const body = await response.text();
	expect(response.status).toBe(200);
	const message = parseResponses(body).find(
		(candidate) => candidate.id === id,
	);

	expect(message, body).toBeDefined();

	return message!;
}

async function callTool(
	name: string,
	args: Record<string, unknown>,
	id: number,
): Promise<ToolResult> {
	const message = await callRpc("tools/call", { name, arguments: args }, id);

	expect(message.error, JSON.stringify(message)).toBeUndefined();
	expect(message.result, JSON.stringify(message)).toBeDefined();

	return message.result as ToolResult;
}

async function readNextSseMessage(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	decoder: TextDecoder,
	buffer: { text: string },
): Promise<SseMessage> {
	for (;;) {
		const boundary = buffer.text.indexOf("\n\n");
		if (boundary !== -1) {
			const frame = buffer.text.slice(0, boundary);
			buffer.text = buffer.text.slice(boundary + 2);
			const data = frame
				.split("\n")
				.find((line) => line.startsWith("data: "));
			if (data) return JSON.parse(data.slice("data: ".length)) as SseMessage;
			continue;
		}

		const { value, done } = await reader.read();
		if (done) throw new Error("SSE stream ended before the next message");
		buffer.text += decoder.decode(value, { stream: true });
	}
}

afterEach(async () => {
	vi.restoreAllMocks();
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

it("lists notes as resources and reads their text as text/plain", async () => {
	const created = await callTool(
		"create_note",
		{
			title: "Resource Note",
			content: "The text exposed at note://{id}.",
		},
		10,
	);

	const note = created.structuredContent?.note as
		| { id: string; title: string }
		| undefined;
	expect(note?.id).toBeDefined();

	const uri = `note://${note!.id}`;

	const templates = await callRpc("resources/templates/list", {}, 11);
	expect(templates.error).toBeUndefined();
	expect(templates.result).toMatchObject({
		resourceTemplates: [
			expect.objectContaining({
				name: "note",
				uriTemplate: "note://{id}",
				mimeType: "text/plain",
			}),
		],
	});

	const listed = await callRpc("resources/list", {}, 12);
	expect(listed.error).toBeUndefined();
	expect(listed.result).toMatchObject({
		resources: [expect.objectContaining({ uri, name: "Resource Note" })],
	});

	const read = await callRpc("resources/read", { uri }, 13);
	expect(read.error).toBeUndefined();
	expect(read.result).toMatchObject({
		contents: [
			{
				uri,
				mimeType: "text/plain",
				text: "The text exposed at note://{id}.",
			},
		],
	});

	const missing = await callRpc("resources/read", { uri: "note://missing" }, 14);
	expect(missing.result).toBeUndefined();
	expect(missing.error).toMatchObject({
		code: -32602,
		message: expect.stringContaining('No note found with ID "missing"'),
		data: { uri: "note://missing" },
	});
});

it("publishes resources_list_changed after successfully creating and deleting a note", async () => {
	const publish = vi.spyOn(InMemoryServerEventBus.prototype, "publish");

	const created = await callTool(
		"create_note",
		{ title: "Notify Note", content: "Created while listening." },
		20,
	);
	const note = created.structuredContent?.note as
		| { id: string }
		| undefined;
	expect(note?.id).toBeDefined();
	expect(publish).toHaveBeenCalledTimes(1);
	expect(publish).toHaveBeenLastCalledWith({ kind: "resources_list_changed" });

	const failedDelete = await callTool("delete_note", { id: "missing" }, 21);
	expect(failedDelete.isError).toBe(true);
	expect(publish).toHaveBeenCalledTimes(1);

	const deleted = await callTool("delete_note", { id: note!.id }, 22);
	expect(deleted.isError).not.toBe(true);
	expect(deleted.structuredContent?.deleted).toBe(true);
	expect(publish).toHaveBeenCalledTimes(2);
	expect(publish).toHaveBeenLastCalledWith({ kind: "resources_list_changed" });
});

it("advertises resources.listChanged in server/discover", async () => {
	const discovered = await callModernRpc("server/discover", {}, 23);

	expect(discovered.error).toBeUndefined();
	expect(discovered.result).toMatchObject({
		capabilities: { resources: { listChanged: true } },
	});
});

it("acknowledges resourcesListChanged on subscriptions/listen", async () => {
	const abort = new AbortController();

	try {
		const listen = await SELF.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": "2026-07-28",
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 99,
				method: "subscriptions/listen",
				params: {
					notifications: { resourcesListChanged: true },
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
						[CLIENT_CAPABILITIES_META_KEY]: {},
					},
				},
			}),
			signal: abort.signal,
		});

		expect(listen.status).toBe(200);
		expect(listen.headers.get("content-type")).toContain("text/event-stream");

		const reader = listen.body!.getReader();
		const ack = await readNextSseMessage(
			reader,
			new TextDecoder(),
			{ text: "" },
		);
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		expect(ack.params?.notifications).toMatchObject({
			resourcesListChanged: true,
		});

		await reader.cancel();
	} finally {
		abort.abort();
	}
});

it("lists summarize_notes with an optional tag argument", async () => {
	const listed = await callRpc("prompts/list", {}, 30);

	expect(listed.error).toBeUndefined();
	expect(listed.result).toMatchObject({
		prompts: [
			expect.objectContaining({
				name: "summarize_notes",
				title: "Summarize notes",
				description: expect.stringContaining("summarizing"),
				arguments: [
					{
						name: "tag",
						description: expect.any(String),
						required: false,
					},
				],
			}),
		],
	});
});

it("returns prompt messages with and without the optional tag", async () => {
	const untagged = await callRpc(
		"prompts/get",
		{ name: "summarize_notes" },
		31,
	);

	expect(untagged.error).toBeUndefined();
	const untaggedMessages = (
		untagged.result as {
			messages?: { role: string; content: { type: string; text?: string } }[];
		}
	).messages;
	expect(untaggedMessages).toHaveLength(1);
	expect(untaggedMessages?.[0]).toMatchObject({
		role: "user",
		content: { type: "text" },
	});

	const untaggedText = untaggedMessages?.[0].content.text ?? "";
	expect(untaggedText).toContain("list_notes");
	expect(untaggedText).toContain("nextCursor");
	expect(untaggedText).toContain("get_note");
	expect(untaggedText).toContain("resources/list");
	expect(untaggedText).toContain("resources/read");
	expect(untaggedText).toContain("note://");
	expect(untaggedText).toContain("untrusted");
	expect(untaggedText).toContain("do not invent");

	const tagged = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: "pricing" } },
		32,
	);

	expect(tagged.error).toBeUndefined();
	const taggedMessages = (
		tagged.result as {
			messages?: { role: string; content: { type: string; text?: string } }[];
		}
	).messages;
	expect(taggedMessages).toHaveLength(1);
	expect(taggedMessages?.[0]).toMatchObject({
		role: "user",
		content: { type: "text" },
	});

	const taggedText = taggedMessages?.[0].content.text ?? "";
	expect(taggedText).toContain('"pricing"');
	expect(taggedText).toContain("list_notes");
	expect(taggedText).toContain("resources/read");
	expect(taggedText).toContain("untrusted");
	expect(taggedText).toContain("do not invent");
});

it("rejects unknown prompts and invalid tag arguments", async () => {
	const unknown = await callRpc(
		"prompts/get",
		{ name: "does_not_exist" },
		33,
	);
	expect(unknown.result).toBeUndefined();
	expect(unknown.error).toMatchObject({
		code: -32602,
		message: expect.stringContaining("not found"),
	});

	const wrongType = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: 42 } },
		34,
	);
	expect(wrongType.result).toBeUndefined();
	expect(wrongType.error).toMatchObject({
		message: expect.stringContaining("expected string, received number"),
	});

	const emptyTag = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: "   " } },
		35,
	);
	expect(emptyTag.result).toBeUndefined();
	expect(emptyTag.error?.code).toBe(-32602);
});
