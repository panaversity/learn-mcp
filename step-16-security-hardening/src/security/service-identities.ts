/**
 * Step 16 ("Authority at run time" in AGENTS.md, book lesson 20.14): work
 * with no person behind it runs under its own named service identity, with
 * the least it needs to do its job, and every log line it writes says which.
 *
 * Neither identity has special database rights. Each works through the same
 * connector role as every tool (no BYPASSRLS), one company at a time, inside
 * that company's own transaction under row-level security. Anything done FOR
 * a user (delivering an event to a subscriber, importing their rows) is still
 * re-checked against that user's current membership and role by the handler
 * that does it.
 */
export type ServiceIdentity = {
  /** What its log lines carry in `by`. */
  id: `service:${string}`;
  /** Everything it may do. Nothing else is written by it. */
  may: readonly string[];
};

/** The cron sweep (src/events/consumer.ts sweepUnpublishedEvents). */
export const EVENTS_SWEEP: ServiceIdentity = {
  id: "service:events-sweep",
  may: [
    "read each company's unpublished events, in a read-only transaction",
    "send them to the events queue again, with the envelope of the user whose action caused them",
  ],
};

/** The dead-letter queue's consumer (src/imports/consumer.ts handleDeadLetter). */
export const IMPORTS_DEAD_LETTER: ServiceIdentity = {
  id: "service:imports-dead-letter",
  may: ["mark the rows of a dead-lettered import message as failed, in that import's company; it writes no orders"],
};
