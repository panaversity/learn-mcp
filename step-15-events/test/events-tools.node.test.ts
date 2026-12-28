// Step 15: `list_recent_events` text fallback. Some clients show only `content`, not
// `structuredContent`, so the text must carry the event details itself.
import { describe, expect, it } from "vitest";
import { formatEventsText } from "../src/events/tools.js";
import type { EventOccurrence } from "../src/events/events.js";

function ev(overrides: Partial<EventOccurrence> = {}): EventOccurrence {
  return {
    eventId: "order.created:org-a:order-1",
    name: "order.created",
    timestamp: "2026-12-09T10:20:35.000Z",
    data: { order_id: "order-1", total: 19.99, customer_name: "Ada Lovelace" },
    cursor: "eyJzZXEiOjF9",
    ...overrides,
  };
}

describe("formatEventsText", () => {
  it("says so when there are no events", () => {
    expect(formatEventsText([])).toBe("0 event(s).");
  });

  it("includes name, eventId, timestamp and payload for every event", () => {
    const text = formatEventsText([ev(), ev({ eventId: "sales.threshold_reached:org-a:2026-12", name: "sales.threshold_reached", data: { month: "2026-12", total: 19.99, threshold: 10 } })]);
    expect(text).toMatch(/^2 event\(s\), newest first:/);
    expect(text).toContain("order.created | order.created:org-a:order-1 | 2026-12-09T10:20:35.000Z");
    expect(text).toContain('"total":19.99');
    expect(text).toContain("sales.threshold_reached | sales.threshold_reached:org-a:2026-12");
  });

  it("omits the payload separator when data is empty", () => {
    expect(formatEventsText([ev({ data: undefined })])).not.toContain(" | {");
  });
});
