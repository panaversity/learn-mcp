import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetInputSchema = z.object({
	name: z.string().min(1).describe("The person to greet."),
});

const greetOutputSchema = z.object({
	greeting: z.string(),
});

const getTimeInputSchema = z.object({
	timezone: z
		.string()
		.min(1)
		.optional()
		.describe("IANA timezone, for example Asia/Singapore. Defaults to UTC."),
});

const getTimeOutputSchema = z.object({
	timezone: z.string(),
	time: z.string(),
});

function createServer() {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet",
			description: "Return a friendly greeting for a named person.",
			inputSchema: greetInputSchema,
			outputSchema: greetOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const greeting = `Hello, ${name}!`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get time",
			description: "Return the current time, optionally in an IANA timezone.",
			inputSchema: getTimeInputSchema,
			outputSchema: getTimeOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const selectedTimezone = timezone ?? "UTC";
			try {
				const time = new Intl.DateTimeFormat("en-GB", {
					dateStyle: "full",
					timeStyle: "long",
					timeZone: selectedTimezone,
				}).format(new Date());

				return {
					content: [
						{
							type: "text",
							text: `The current time in ${selectedTimezone} is ${time}.`,
						},
					],
					structuredContent: { timezone: selectedTimezone, time },
				};
			} catch {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${selectedTimezone}" is not a valid IANA timezone. Try a name like Asia/Singapore or UTC.`,
						},
					],
				};
			}
		},
	);

	return server;
}

const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

type FetchContext = Parameters<typeof mcpHandler>[2];

export default {
	fetch(request: Request, env: Env, ctx: FetchContext) {
		return mcpHandler(request, env, ctx);
	},
};
