import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const SERVER_INFO = { name: "stockroom-inventory-step-01", version: "0.0.0" } as const;

const GreetInput = z.object({
  name: z.string().min(1).max(200).describe("Name of the person to greet."),
});

const GreetOutput = z.object({
  greeting: z.string().describe("Full greeting sentence."),
  name: z.string().describe("Name that was greeted."),
});

const TimeInput = z.object({
  timezone: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("IANA time zone name, e.g. 'Europe/London' or 'Asia/Karachi'. Defaults to UTC."),
});

const TimeOutput = z.object({
  iso: z.string().describe("Current time as ISO 8601 string."),
  timezone: z.string().describe("IANA time zone used."),
  formatted: z.string().describe("Human-readable local time."),
});

// Handler created ONCE at module level. The factory runs per request and
// builds a fresh McpServer; nothing request-specific is kept in module scope.
const mcp = createMcpHandler(
  () => {
    const server = new McpServer(SERVER_INFO);

    server.registerTool(
      "greet",
      {
        title: "Greet",
        description:
          "Return a friendly greeting for a person. Use when the user wants to say hello to a specific name.",
        inputSchema: GreetInput,
        outputSchema: GreetOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ name }) => {
        const greeting = `Hello, ${name}! Welcome to Stockroom Inventory.`;
        return {
          content: [{ type: "text", text: greeting }],
          structuredContent: { greeting, name },
        };
      },
    );

    server.registerTool(
      "get_time",
      {
        title: "Get current time",
        description:
          "Return the current time. Optionally pass an IANA time zone name such as 'Europe/London'; defaults to UTC.",
        inputSchema: TimeInput,
        outputSchema: TimeOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false, // time changes between calls
          openWorldHint: false,
        },
      },
      ({ timezone }) => {
        const tz = timezone ?? "UTC";
        const now = new Date();
        try {
          const formatted = new Intl.DateTimeFormat("en-US", {
            timeZone: tz,
            dateStyle: "full",
            timeStyle: "long",
          }).format(now);
          return {
            content: [{ type: "text", text: `Current time in ${tz}: ${formatted}` }],
            structuredContent: { iso: now.toISOString(), timezone: tz, formatted },
          };
        } catch {
          // Unknown IANA name: recoverable error, not an opaque throw.
          return {
            content: [
              {
                type: "text",
                text: `Unknown time zone '${tz}'. Use an IANA name like 'Europe/London', or omit it for UTC.`,
              },
            ],
            isError: true,
          };
        }
      },
    );

    return server;
  },
  { route: "/mcp" },
);

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
    return mcp(request, env, ctx);
  },
};
