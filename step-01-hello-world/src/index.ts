import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * A stockroom is a place where goods are kept before they are sold, so the two
 * tools here are deliberately small: one proves the model can call a tool with
 * an argument, the other proves it can choose between tools.
 */

function createStockroomServer(): McpServer {
  const server = new McpServer({
    name: "stockroom-sales-assistant",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for one person by name. Use it when the user asks to be greeted, or to check that this server is reachable.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(80)
          .describe("The name of the person to greet, for example 'Ayesha'."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello ${name}! Stockroom's sales assistant is connected and ready.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Current time",
      description:
        "Return the current date and time, optionally in a specific IANA time zone such as 'Asia/Karachi'. Use it whenever the user asks what time or date it is.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA time zone name, for example 'Asia/Karachi' or 'Europe/London'. Omit it to use UTC.",
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A wrong zone name is a mistake the caller can fix, so answer with a
        // recoverable error instead of throwing an opaque one.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `${formatted} (${zone})` }],
        structuredContent: {
          timezone: zone,
          iso: now.toISOString(),
          formatted,
        },
      };
    },
  );

  return server;
}

// Created once per Worker instance. It is only a router: for every request it
// calls the factory above, which builds a brand-new McpServer with fresh tools.
// Nothing about a request is kept here, so any instance can answer any request.
const handler = createMcpHandler(createStockroomServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
