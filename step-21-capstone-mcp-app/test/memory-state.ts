import { type Draft, type RateWindow, type UserStateStore, decideRate } from "../src/user-state";

/** The Durable Object's behaviour in memory, for tests that only need its contract. */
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
