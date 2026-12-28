import { describe, expect, it } from "vitest";
import { isEventsQueue } from "../../src/events/publish";
import { isDeadLetterQueue } from "../../src/imports/consumer";

// Step 18: staging's queues have an environment prefix, so the queue() handler
// routes by the ending of the name. A wrong route would send events to the
// import consumer (dropped as malformed) or treat live imports as dead letters.
describe("queue routing works in every environment", () => {
  it.each([
    ["learn-mcp-step-18-events", true, false],
    ["learn-mcp-step-18-staging-events", true, false],
    ["learn-mcp-step-18-order-imports", false, false],
    ["learn-mcp-step-18-staging-order-imports", false, false],
    ["learn-mcp-step-18-order-imports-dlq", false, true],
    ["learn-mcp-step-18-staging-order-imports-dlq", false, true],
  ])("%s", (queue, events, deadLetters) => {
    expect(isEventsQueue(queue)).toBe(events);
    expect(isDeadLetterQueue(queue)).toBe(deadLetters);
  });
});
