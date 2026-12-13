// Step 14 TaskStatus widget: show task progress (working / input_required / cancelled / failed) then the result.
// Standard @modelcontextprotocol/ext-apps only. Tenant safety is SERVER-side; render text safely (no raw HTML).
import { createApp, esc } from "./shared.js";

const app = createApp("TaskStatus");
const root = document.getElementById("root")!;

interface TaskLike {
  taskId?: string; status?: string; statusMessage?: string;
  result?: { structuredContent?: Record<string, unknown>; content?: unknown; isError?: boolean };
  error?: { message?: string };
  inputRequests?: Record<string, unknown>;
}

function render(task: TaskLike | undefined) {
  const t = task ?? {};
  const status = esc(t.status ?? "working");
  const msg = t.statusMessage ? `<p class="msg">${esc(t.statusMessage)}</p>` : "";
  let body = "";
  if (t.status === "completed" && t.result) {
    const sc = t.result.structuredContent;
    body = `<h3>Result</h3><pre>${esc(JSON.stringify(sc ?? t.result.content ?? null, null, 2))}</pre>`;
  } else if (t.status === "failed") {
    body = `<p class="err">${esc(t.error?.message ?? "Task failed.")}</p>`;
  } else if (t.status === "input_required") {
    body = `<p class="warn">Input required — confirm to continue.</p>`;
  } else if (t.status === "cancelled") {
    body = `<p class="warn">Task cancelled.</p>`;
  } else {
    body = `<p class="msg">Working…</p>`;
  }
  root.innerHTML =
    `<div class="task"><div class="status ${status}">${status}</div>` +
    `<div class="id">${esc(t.taskId ?? "")}</div>${msg}${body}</div>`;
}

app.ontoolresult = (result: unknown) => {
  const r = result as { structuredContent?: TaskLike } & TaskLike;
  render((r?.structuredContent ?? r) as TaskLike);
};

app.connect().then(() => render(undefined)).catch(() => render(undefined));
