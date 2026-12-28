import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./auth/caller";
import { registerSummarizeNotesPrompt } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetCurrentUser } from "./tools/get-current-user";
import { registerListCompanyMembers } from "./tools/list-company-members";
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
 * `caller` is the verified user, company and role for THIS request (see
 * auth/caller.ts). Tools receive it from here, never from their arguments.
 *
 * The notes are in the NOTES KV namespace, never in memory: Cloudflare runs
 * many copies of this Worker and may start or stop any of them at any time,
 * so only storage outside the Worker is shared and lasting.
 */
export function createServer(caller: Caller, hooks: ServerHooks = {}): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.4.0" });
  const onNotesChanged = hooks.onNotesChanged ?? (() => {});

  // Tools: the model decides when to call these. Read tools first, then the ones that change data.
  registerGetCurrentUser(server, caller);
  registerListCompanyMembers(server, env.DB, caller);
  registerListNotes(server, env.NOTES, caller);
  registerGetNote(server, env.NOTES, caller);
  registerCreateNote(server, env.NOTES, caller, onNotesChanged);
  registerDeleteNote(server, env.NOTES, caller, onNotesChanged);

  // Resources: the host app (or the user, through its menu) decides what to attach.
  registerNoteResources(server, env.NOTES, caller);

  // Prompts: the user picks these from the client's menu.
  registerSummarizeNotesPrompt(server);

  return server;
}
