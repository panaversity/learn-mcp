import { postMcp, readBody } from "./mcp";

// Step 14: talking to /mcp as a client that supports the Tasks extension.

const PROTOCOL_VERSION = "2026-07-28";
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** The request _meta of a client that supports Tasks (repeated on every request: there is no session). */
export const tasksMeta = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": { extensions: { [TASKS_EXTENSION]: {} } },
};

export type TaskBody = {
  resultType?: string;
  taskId: string;
  status: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  result?: { isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: Record<string, unknown> };
};

export type RpcResponse<T> = { result?: T; error?: { code: number; message: string } };

/** Calls a tool as a Tasks-capable client. The answer may be a task handle or a plain result. */
export async function callToolAsTaskClient(token: string, name: string, args: Record<string, unknown> = {}): Promise<RpcResponse<TaskBody & Record<string, unknown>>> {
  return (await readBody(await postMcp(token, "tools/call", { _meta: tasksMeta, name, arguments: args }, name))) as never;
}

/** tasks/get, with the Mcp-Name header carrying the task id (SEP-2243). */
export async function getTask(token: string, taskId: string): Promise<RpcResponse<TaskBody>> {
  return (await readBody(await postMcp(token, "tasks/get", { _meta: tasksMeta, taskId }, taskId))) as never;
}

/** tasks/update: answers the task's open input requests. */
export async function updateTask(token: string, taskId: string, inputResponses: Record<string, unknown>): Promise<RpcResponse<Record<string, unknown>>> {
  return (await readBody(await postMcp(token, "tasks/update", { _meta: tasksMeta, taskId, inputResponses }, taskId))) as never;
}

/** tasks/cancel. */
export async function cancelTask(token: string, taskId: string): Promise<RpcResponse<Record<string, unknown>>> {
  return (await readBody(await postMcp(token, "tasks/cancel", { _meta: tasksMeta, taskId }, taskId))) as never;
}

/** Polls tasks/get until the task leaves "working" (much faster than a real client would). */
export async function waitForTask(token: string, taskId: string): Promise<TaskBody> {
  for (let i = 0; i < 80; i++) {
    const { result, error } = await getTask(token, taskId);
    if (error) throw new Error(`tasks/get failed: ${error.message}`);
    if (result && result.status !== "working") return result;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`task ${taskId} still working`);
}
