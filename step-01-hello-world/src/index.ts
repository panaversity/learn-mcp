import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once: the handler holds no request data.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// Export an object, because a function default export is treated as a WorkerEntrypoint class.
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler;
