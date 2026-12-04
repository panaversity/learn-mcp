import { type Draft, type RateWindow, type UserStateStore, decideRate } from "../src/user-state";

/**
 * A stand-in for the Durable Object, for tests about the tools rather than
 * about storage. It applies the same `decideRate` rule the object applies, so a
 * rate-limit test still tests the real decision, not a second implementation.
 *
 * Nothing in production uses this: `getUserState` always talks to the object.
 */
export function memoryUserState(options: { limit?: number } = {}): UserStateStore {
  let draft: Draft | null = null;
  let window: RateWindow | null = null;

  return {
    async readDraft() {
      return draft;
    },
    async writeDraft(next) {
      draft = next;
    },
    async clearDraft() {
      const existed = draft !== null;
      draft = null;
      return existed;
    },
    async takeWriteToken(now) {
      const { next, decision } = decideRate(window, now, options.limit);
      if (decision.allowed) window = next;
      return decision;
    },
  };
}
