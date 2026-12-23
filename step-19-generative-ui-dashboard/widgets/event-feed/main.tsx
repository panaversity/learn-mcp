import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import { Notice, WidgetFrame } from "../shared/components";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";
import "./event-feed.css";

type EventRow = {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, string | number | boolean | null>;
};

function readEvents(result: CallToolResult): EventRow[] | null {
  return readStructured(result, (raw) => (Array.isArray(raw.events) ? (raw.events as EventRow[]) : null));
}

function amount(value: unknown, currency: unknown): string {
  const number = Number(value ?? 0);
  const formatted = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(number);
  return `${formatted} ${String(currency ?? "")}`.trim();
}

function summarize(event: EventRow): string {
  if (event.name === "order.created") {
    return `Order ${String(event.data.orderId ?? "?")} for ${String(event.data.customerName ?? "a customer")} · ${amount(event.data.totalAmount, event.data.currency)}`;
  }
  if (event.name === "sales.threshold_reached") {
    return `${String(event.data.month ?? "")}: sales reached ${amount(event.data.total, event.data.currency)} against a ${amount(event.data.threshold, event.data.currency)} target`;
  }
  return event.name;
}

/**
 * The event feed: shows recent events and turns them into a next step.
 * This is the "event leads to a task or a widget" example - a threshold event
 * starts a report task, an order event opens that customer's orders.
 */
function EventFeed() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setNotice(textOf(result) ?? "The event tool could not run.");
      return;
    }
    const parsed = readEvents(result);
    if (parsed) {
      setEvents(parsed);
      setNotice(null);
    }
  });

  async function startReport(event: EventRow) {
    if (!app) return;
    const month = String(event.data.month ?? "");
    setBusyId(event.eventId);
    setNotice(null);
    try {
      // The host runs this as the signed-in user, so the report tool's
      // tenant, role and task checks apply exactly as they do to the model.
      const result = await app.callServerTool({
        name: "generate_sales_report",
        arguments: { from: month, to: month }
      });
      if (result.isError) {
        setNotice(textOf(result) ?? "The report did not start.");
        return;
      }
      setNotice(`Report task started for ${month}. The task status widget tracks it.`);
      void app
        .sendMessage({
          role: "user",
          content: [{ type: "text", text: `Started a sales report for ${month} from the event feed.` }]
        })
        .catch(() => undefined);
    } catch {
      setNotice("Could not start the report.");
    } finally {
      setBusyId(null);
    }
  }

  async function showOrders(event: EventRow) {
    if (!app) return;
    setBusyId(event.eventId);
    setNotice(null);
    try {
      const result = await app.callServerTool({
        name: "list_orders",
        arguments: { customer: String(event.data.customerId ?? ""), limit: 5 }
      });
      if (result.isError) {
        setNotice(textOf(result) ?? "Could not list orders.");
        return;
      }
      const structured = result.structuredContent as { orders?: unknown[] } | undefined;
      setNotice(`Found ${structured?.orders?.length ?? 0} order(s) for this customer; the orders table is in the chat.`);
    } catch {
      setNotice("Could not list orders.");
    } finally {
      setBusyId(null);
    }
  }

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (!events) return <Notice>Waiting for recent events...</Notice>;

  return (
    <WidgetFrame title="Recent events" subtitle={`${events.length} event(s)`} label="Recent events">
      {events.length === 0 ? (
        <Notice>No events recorded yet.</Notice>
      ) : (
        <ul className="event-list">
          {events.map((event) => (
            <li className="event-item" key={event.eventId}>
              <div className="event-head">
                <span className={`event-chip ${event.name === "sales.threshold_reached" ? "is-threshold" : ""}`}>
                  {event.name}
                </span>
                <time className="muted" dateTime={event.timestamp}>
                  {new Date(event.timestamp).toLocaleString()}
                </time>
              </div>
              <p className="event-summary">{summarize(event)}</p>
              <div className="event-actions">
                {event.name === "sales.threshold_reached" ? (
                  <button type="button" onClick={() => startReport(event)} disabled={busyId === event.eventId}>
                    {busyId === event.eventId ? "Starting..." : "Start sales report"}
                  </button>
                ) : null}
                {event.name === "order.created" ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => showOrders(event)}
                    disabled={busyId === event.eventId}
                  >
                    {busyId === event.eventId ? "Loading..." : "Show this customer's orders"}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {notice ? <Notice role="status">{notice}</Notice> : null}
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<EventFeed />);
