import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// The handler calls this for every request, so each request gets its own server.
export function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use when the user asks to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("Name of the person to greet, for example 'Ayesha'"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Nice to meet you.`;
      return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get current time",
      description:
        "Return the current date and time. Use when the user asks what time or date it is. For a particular place, pass its IANA timezone; without one the result is in UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA timezone name, for example 'Asia/Karachi' or 'Europe/London'. Defaults to 'UTC'."),
      }),
      outputSchema: z.object({ timezone: z.string(), time: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        // Intl throws on an unknown zone; tell the model how to correct the call.
        return {
          content: [{ type: "text", text: `Unknown timezone "${timezone}". Use an IANA name such as "Asia/Karachi".` }],
          isError: true,
        };
      }
      const time = formatter.format(new Date());
      return {
        content: [{ type: "text", text: `${time} (${timezone})` }],
        structuredContent: { timezone, time },
      };
    },
  );

  return server;
}
