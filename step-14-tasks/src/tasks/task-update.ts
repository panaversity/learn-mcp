// MCP Tasks `tasks/update` for Step 14 — answering an `input_required` task.
//
// The only input_required source on this server is the `confirm-large-report` elicitation emitted by the
// generate_sales_report Workflow when a report would cover more than LARGE_REPORT_DAYS. The client answers
// with `inputResponses`. Security (re-checked on EVERY request; nothing trusted from params):
//   - identity comes ONLY from the verified token; never org_id/user_id from params;
//   - the task must belong to the caller's company AND the caller (same company + user who started it);
//   - membership is re-checked against D1 right before acting; a user removed while the task waited is
//     CANCELLED (terminated) with a clear reason and nothing is written / no event is sent;
//   - update is only valid on a task currently in `input_required`; terminal states never change.
import { z } from "zod";
import { CONFIRM_INPUT_KEY } from "./tasks.js";

export const TaskIdSchema = z.string().min(1).max(200).regex(/^sr_[A-Za-z0-9]+$/);

/** ElicitResult shape for one outstanding inputRequest. */
export const ElicitResultSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

/** `tasks/update` params. No company/user fields accepted. */
export const TaskUpdateParams = z.object({
  taskId: TaskIdSchema,
  inputResponses: z.record(z.string(), ElicitResultSchema).optional(),
}).strict();

export type TaskUpdateInput = z.infer<typeof TaskUpdateParams>;

export type TaskUpdateDecision =
  | { kind: "confirm"; key: string }              // accepted + confirm=true -> send CONFIRM_EVENT_TYPE, resume
  | { kind: "cancel"; reason: string }            // declined/cancelled/not confirmed -> cancel task
  | { kind: "noop"; reason: string };             // nothing actionable

/** Pure decision from the task's current status + the client's inputResponses. No I/O. */
export function taskUpdateDecision(
  currentStatus: string,
  inputResponses: Record<string, { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }> | undefined,
  key: string = CONFIRM_INPUT_KEY,
): TaskUpdateDecision {
  if (currentStatus === "completed" || currentStatus === "failed" || currentStatus === "cancelled") {
    return { kind: "noop", reason: `Task is in terminal state '${currentStatus}'; no update applies.` };
  }
  if (currentStatus !== "input_required") {
    return { kind: "noop", reason: `Task is '${currentStatus}', not 'input_required'; no update applies.` };
  }
  const answer = inputResponses?.[key];
  // Client declined, cancelled, or didn't confirm -> cancel the task (never resume).
  if (!answer || answer.action !== "accept") return { kind: "cancel", reason: "User did not confirm the large report." };
  if ((answer.content as { confirm?: unknown } | undefined)?.confirm !== true) {
    return { kind: "cancel", reason: "User did not confirm the large report." };
  }
  return { kind: "confirm", key };
}

/** Confirmation accepted? (mirrors tasks.ts confirmationAccepted; local to avoid cycles) */
export function inputConfirmed(
  inputResponses: Record<string, { action: string; content?: Record<string, unknown> }> | undefined,
  key: string = CONFIRM_INPUT_KEY,
): boolean {
  const r = inputResponses?.[key];
  return !!r && r.action === "accept" && (r.content as { confirm?: unknown } | undefined)?.confirm === true;
}
