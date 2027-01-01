import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Built ONCE, when the Worker starts. The handler holds no request data.
// For every request it calls the factory below, which builds a fresh McpServer.
const handler = createMcpHandler(
  () => {
    // A new server for every request: nothing about a request lives in module scope.
    const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

    server.registerTool(
      "greet",
      {
        title: "Greet someone",
        description:
          "Say hello to a person by name. Use this when the user asks to greet, welcome or say hi to someone. It does not tell the time.",
        inputSchema: z.object({
          name: z.string().min(1).max(100).describe("The name of the person to greet, for example Asma"),
        }),
        outputSchema: z.object({ greeting: z.string() }),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ name }) => {
        const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
        return {
          content: [{ type: "text", text: output.greeting }],
          structuredContent: output,
        };
      },
    );

    server.registerTool(
      "get_time",
      {
        title: "Get the current time",
        description:
          "Get the current date and time. Use this when the user asks what time or date it is, in any city or time zone. Optionally pass an IANA timezone such as Asia/Karachi; the default is UTC.",
        inputSchema: z.object({
          timezone: z
            .string()
            .max(64)
            .optional()
            .describe("IANA time zone name, for example Asia/Karachi or Europe/London. Defaults to UTC."),
        }),
        outputSchema: z.object({ timezone: z.string(), time: z.string() }),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ timezone }) => {
        const tz = timezone ?? "UTC";
        try {
          const time = new Intl.DateTimeFormat("en-GB", {
            timeZone: tz,
            dateStyle: "full",
            timeStyle: "long",
          }).format(new Date());
          const output = { timezone: tz, time };
          return {
            content: [{ type: "text", text: `${time} (${tz})` }],
            structuredContent: output,
          };
        } catch {
          // A recoverable error: tell the model how to fix its next call.
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `"${tz}" is not a valid IANA time zone. Try a name like Asia/Karachi, Europe/London or America/New_York.`,
              },
            ],
          };
        }
      },
    );

    return server;
  },
  { route: "/mcp" },
);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return handler(request, env, ctx);
    }
    if (url.pathname === "/") {
      return new Response("learn-mcp-step-01 is running. The MCP endpoint is /mcp.", { status: 200 });
    }
    // Everything else must be a real 404. Answering 200 on paths like /.well-known/oauth-*
    // makes clients think this server has a sign-in service and try to register with it.
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
