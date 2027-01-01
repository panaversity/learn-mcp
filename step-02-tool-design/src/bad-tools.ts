import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const server = new McpServer({
        name: "bad-notes-server",
        version: "1.0.0",
});

server.registerTool(
        "do_stuff",
        {
                inputSchema: {
                        data: z.string().optional(),
                },
        },
        async ({ data }) => {
                return {
                        content: [
                                {
                                        type: "text",
                                        text: data ?? "No data provided.",
                                },
                        ],
                };
        },
);

export { server as badDesignServer };
