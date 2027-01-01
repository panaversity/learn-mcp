import { expect, it } from "vitest";

import worker from "../src/index";

type TextContent = { type: string; text?: string };
type ToolResult = {
	content?: TextContent[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};
type JsonRpcResponse = {
	id?: string | number;
	result?: ToolResult;
	error?: { code: number; message: string };
};
type FetchEnv = Parameters<typeof worker.fetch>[1];
type FetchContext = Parameters<typeof worker.fetch>[2];

const fetchEnv = {} as FetchEnv;
const fetchContext = {} as FetchContext;
const names = Array.from(
	{ length: 20 },
	(_, index) => `Learner-${String(index + 1).padStart(2, "0")}`,
);

function greetRequest(name: string, id: number): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			host: "localhost",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name: "greet", arguments: { name } },
		}),
	});
}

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

async function callGreet(name: string, id: number): Promise<string> {
	const response = await worker.fetch(
		greetRequest(name, id),
		fetchEnv,
		fetchContext,
	);
	expect(response.status, `status for ${name}`).toBe(200);

	const body = await response.text();
	const message = parseResponses(body).find((candidate) => candidate.id === id);
	expect(message, body).toBeDefined();
	expect(message?.error, body).toBeUndefined();
	expect(message?.result?.isError, body).not.toBe(true);

	const structuredGreeting = message?.result?.structuredContent?.greeting;
	const text =
		message?.result?.content?.find((part) => part.type === "text")?.text ??
		(typeof structuredGreeting === "string" ? structuredGreeting : undefined);
	expect(typeof text, body).toBe("string");

	return text ?? "";
}

it("keeps 20 concurrent greet calls separate", async () => {
	const greetings = await Promise.all(
		names.map((name, index) => callGreet(name, index + 1)),
	);

	greetings.forEach((greeting, index) => {
		const name = names[index]!;
		expect(greeting).toContain(name);
		for (const otherName of names) {
			if (otherName !== name) {
				expect(greeting).not.toContain(otherName);
			}
		}
	});
});
