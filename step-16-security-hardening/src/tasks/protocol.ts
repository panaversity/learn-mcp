import { CLIENT_CAPABILITIES_META_KEY, ProtocolError, ProtocolErrorCode, type CallToolResult, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Step 14: the MCP Tasks extension (io.modelcontextprotocol/tasks), the wire
 * shapes only. https://modelcontextprotocol.io/extensions/tasks/overview
 *
 * WHY HAND-WRITTEN. The MCP SDK we use (@modelcontextprotocol/server 2.4.0)
 * has no Tasks runtime yet: it ships the skills extension (step 10) but not
 * this one. It does let a server register its own handlers for tasks/get,
 * tasks/update and tasks/cancel, and it lets a tools/call handler answer with
 * resultType "task". So this file describes the messages, and
 * src/tasks/report-tasks.ts answers them for sales reports.
 *
 * THE LIFECYCLE.
 *   1. The client says, in every request's _meta, that it supports the
 *      extension. Only then may the server answer a tools/call with a task.
 *   2. The tools/call answers at once with a task handle (CreateTaskResult):
 *      resultType "task", the taskId and status "working".
 *   3. The client polls tasks/get { taskId } every pollIntervalMs:
 *        working          still going (statusMessage says how far)
 *        input_required   waiting for the user: inputRequests holds an
 *                         elicitation form; the client shows it and sends
 *                         the answer with tasks/update { taskId, inputResponses }
 *        completed        done: `result` is the tool's result, which may
 *                         itself be an error (isError: true)
 *        failed           a protocol (JSON-RPC) error only
 *        cancelled        stopped by tasks/cancel (or the user said no)
 *      The last three are terminal: once reached, the status never changes.
 *
 * SECURITY. A taskId is a random UUID, too many possibilities to guess, and
 * every tasks/* request is checked against the caller's verified token: a
 * task belongs to the company and user who started it. An unknown id, an
 * expired one and someone else's all get the same "Task not found", so a
 * guessed id reveals nothing.
 */

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** How often the client should poll a running task. A report usually takes under a minute. */
export const POLL_INTERVAL_MS = 5_000;

/**
 * How long a client can count on the task being there. Ours are kept for
 * good (each is a row in the reports table, the company's record), so this is
 * a promise we keep easily: a week, the same as a report's approval window.
 */
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** The task fields every answer carries (the spec's Task). */
export type Task = {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  /** ISO 8601. */
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
};

/**
 * What the task waits for while input_required: standard server requests
 * (here an elicitation/create form), keyed by a name the client echoes back
 * in tasks/update. A key is never reused within one task.
 */
export type InputRequests = Record<string, { method: "elicitation/create"; params: Record<string, unknown> }>;

/** What tasks/get returns: the task, plus its open questions or its result. */
export type DetailedTask = Task & { inputRequests?: InputRequests; result?: CallToolResult };

/** A tools/call answered with a task handle instead of a result. */
export type CreateTaskResult = Task & { resultType: "task" };

/** tasks/get params. The id is checked as a UUID in the handler, so a malformed one is just "not found". */
export const getTaskParams = z.object({ taskId: z.string().max(200) });

/** tasks/cancel params: the same. */
export const cancelTaskParams = getTaskParams;

/**
 * tasks/update params. The answers (inputResponses, keyed like the
 * inputRequests they answer) are lifted out by the SDK and read from
 * ctx.mcpReq.inputResponses, so only the id is checked here.
 */
export const updateTaskParams = getTaskParams;

/**
 * Did the client that sent THIS request say it supports Tasks? Under the
 * 2026-07-28 spec there is no session: the client repeats its capabilities in
 * every request's _meta, and the SDK hands them to us as ctx.mcpReq.envelope.
 * The server must never send a task to a client that didn't ask for them.
 */
export function clientSupportsTasks(ctx: ServerContext | undefined): boolean {
  // The SDK types the envelope as {} (its keys aren't spelled out yet), so read
  // the one key we need as unknown and check its shape ourselves.
  const envelope = ctx?.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { extensions?: Record<string, unknown> } | undefined;
  return capabilities?.extensions?.[TASKS_EXTENSION] !== undefined;
}

/**
 * The one error for a task this caller can't have: unknown, expired, another
 * company's or another user's. JSON-RPC -32602 (invalid params), as the spec says.
 */
export function taskNotFound(): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
}
