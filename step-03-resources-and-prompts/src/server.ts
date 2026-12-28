import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotesPrompt } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

/** Things the server can tell the outside world about. index.ts wires these to the handler. */
export type ServerHooks = {
  /** Called after a note is saved or deleted, so clients can refresh their resource list. */
  onNotesChanged?: () => void;
};

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once per request,
 * so no tool state can leak from one request (or one user) to the next.
 * Each tool lives in its own file under src/tools/ and registers itself here.
 *
 * The notes are in the NOTES KV namespace, never in memory: Cloudflare runs
 * many copies of this Worker and may start or stop any of them at any time,
 * so only storage outside the Worker is shared and lasting.
 */
export function createServer(hooks: ServerHooks = {}): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "0.3.0" });
  const onNotesChanged = hooks.onNotesChanged ?? (() => {});

  // Tools: the model decides when to call these. Read tools first, then the ones that change data.
  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES, onNotesChanged);
  registerDeleteNote(server, env.NOTES, onNotesChanged);

  // Resources: the host app (or the user, through its menu) decides what to attach.
  registerNoteResources(server, env.NOTES);

  // Prompts: the user picks these from the client's menu.
  registerSummarizeNotesPrompt(server);

  return server;
}
