import type { EventName, EventOccurrence, EventPayload } from "./definitions";

/**
 * Step 15, prompt 5: from an event to a widget or a task.
 *
 * An event only says what happened. What makes it useful to a model is
 * knowing what to do next, with which tool and which arguments. So every
 * event we deliver carries a short list of suggested next calls in its `_meta`
 * (the spec lets `_meta` carry anything, outside the payload schema):
 *
 *   order.created            -> list_orders for that day: the OrdersTable widget
 *   sales.threshold_reached  -> get_sales_summary by month: the SalesChart widget
 *                            -> generate_sales_report for the year: a report TASK
 *                               (start_sales_report where tasks aren't supported)
 *
 * They are SUGGESTIONS, never commands. Receiving an event authorizes nothing
 * (the Events spec says so): the model offers them to the user, and each call
 * runs with the user's own token, which re-checks their membership and role.
 * The arguments are built from the payload's own fields, never from free
 * text, so a customer's name can't end up inside a suggested call.
 */
export const NEXT_ACTIONS_META_KEY = "stockroom/next-actions";

export type NextAction = {
  /** The tool to call. */
  tool: string;
  /** Its arguments, ready to pass as they are. */
  arguments: Record<string, unknown>;
  /** What the user will see: a widget, a task, or plain text. */
  shows: "OrdersTable widget" | "SalesChart widget" | "TaskStatus widget (a report task)";
  /** One line for the model: why this call fits the event. */
  why: string;
};

/** The last day of a YYYY-MM month, as YYYY-MM-DD. */
function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

const builders: { [N in EventName]: (data: EventPayload[N]) => NextAction[] } = {
  "order.created": (d) => [
    {
      tool: "list_orders",
      arguments: { from: d.order_date, to: d.order_date, limit: 10 },
      shows: "OrdersTable widget",
      why: `Shows ${d.order_number} with the other orders of ${d.order_date}, so the user can check its lines.`,
    },
  ],
  "sales.threshold_reached": (d) => [
    {
      tool: "get_sales_summary",
      arguments: { group_by: "month", to: lastDayOf(d.month), limit: 6 },
      shows: "SalesChart widget",
      why: `Shows ${d.month} against the five months before it, the quickest way to celebrate the target.`,
    },
    {
      tool: "generate_sales_report",
      arguments: { year: Number(d.month.slice(0, 4)) },
      shows: "TaskStatus widget (a report task)",
      why: `Builds the full report for ${d.month.slice(0, 4)} (January to today) in the background, as a task the user can follow. Offer it; don't start it unasked. Without task support, use start_sales_report with the same arguments.`,
    },
  ],
};

/** The suggested next calls for one event. */
export function nextActions(event: Pick<EventOccurrence, "name" | "data">): NextAction[] {
  const build = builders[event.name] as (data: unknown) => NextAction[];
  return build(event.data);
}

/** An event as it goes on the wire, with its suggestions in _meta. */
export function withNextActions<E extends EventOccurrence>(event: E): E & { _meta: Record<string, unknown> } {
  return { ...event, _meta: { [NEXT_ACTIONS_META_KEY]: nextActions(event) } };
}
