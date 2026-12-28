import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. We pass a factory (not a server
// instance), so the handler builds a fresh McpServer for every request.
// Nothing about a request is ever stored at module level.
const handler = createMcpHandler(
  () =>
    createServer({
      // handler.notify publishes notifications/resources/list_changed to every
      // client with an open subscriptions/listen stream on this handler, in this
      // copy of the Worker. It is called long after `handler` is assigned, so
      // referring to it inside this function is safe.
      onNotesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
