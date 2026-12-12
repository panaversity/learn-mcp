import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createMcpServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0"
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for the supplied name.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The person's name")
      }),
      outputSchema: z.object({
        greeting: z.string()
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}!`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting }
      };
    }
  );

  server.registerTool(
    "get_time",
    {
      description: "Return the current time in an IANA timezone, or UTC when omitted.",
      inputSchema: z.object({
        timezone: z.string().optional().describe("An IANA timezone such as America/New_York")
      }),
      outputSchema: z.object({
        timezone: z.string(),
        time: z.string()
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ timezone }) => {
      const resolvedTimezone = timezone ?? "UTC";

      try {
        const time = new Intl.DateTimeFormat("en", {
          timeZone: resolvedTimezone,
          dateStyle: "full",
          timeStyle: "long"
        }).format(new Date());

        return {
          content: [{ type: "text", text: `${time} (${resolvedTimezone})` }],
          structuredContent: { timezone: resolvedTimezone, time }
        };
      } catch {
        return {
          content: [{
            type: "text",
            text: `Invalid IANA timezone: ${resolvedTimezone}`
          }],
          isError: true
        };
      }
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(createMcpServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }

    return mcpHandler(request, env, ctx);
  }
} satisfies ExportedHandler<Env>;
