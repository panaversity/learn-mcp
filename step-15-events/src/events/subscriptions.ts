// Step 15 subscription model. 
// - Authoritative per-user copy lives in the `UserState` Durable Object (step 11), named org:<orgId>:user:<userId>.
// - A rebuildable company-wide index lives in Neon `event_subscriptions` (org-scoped RLS) for fan-out,
//   because Durable Objects cannot be enumerated. (Trade-off discussed in NOTES.md.)
// - `lastThresholdSent` per user tracks the last `sales.threshold_reached` notified to that user.
import type { EventName } from "./events.js";

export interface EventSubscription {
  id: string;                 // server-derived, deterministic over (principal,url,name,arguments); not accepted as input
  name: EventName;
  arguments: Record<string, unknown>;
  /** webhook callback (https; SSRF-checked); undefined for poll/push subscriptions */
  callbackUrl?: string;
  /** present only for webhook; never logged */
  secret?: string;
  mode: "poll" | "push" | "webhook";
  createdAt: number;
  refreshBefore?: number | null; // webhook TTL grant (ms epoch); null = no expiry
}

/** `lastThresholdSent`: the last monthly-sales threshold sent to this user (for sales.threshold_reached). */
export interface LastThresholdSent { month: string; threshold: number; total: number; sentAt: number; }
