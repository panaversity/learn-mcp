import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadGetNoteTool(server: McpServer) {
  server.registerTool(
    "note",
    {
      inputSchema: z.object({
        input: z.any().optional(),
        id: z.any().optional()
      })
    },
    async ({ input, id }) => {
      const raw = await env.NOTES.get(`note:${id ?? input}`);

      return {
        content: [{ type: "text", text: raw ?? "Not found" }]
      };
    }
  );
}
