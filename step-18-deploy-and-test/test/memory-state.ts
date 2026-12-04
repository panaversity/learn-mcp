import { type Draft, type RateWindow, type UserStateStore, decideRate } from "../src/user-state";

export function memoryUserState(options: { limit?: number } = {}): UserStateStore {
  let draft: Draft | null = null;
  let window: RateWindow | null = null;
  const subscriptions = new Set<string>();
  let threshold: number | null = null;
  let thresholdSent: { month: string; total: number } | null = null;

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
    async subscribeEvent(name) {
      const existed = subscriptions.has(name);
      subscriptions.add(name);
      return !existed;
    },
    async unsubscribeEvent(name) {
      return subscriptions.delete(name);
    },
    async listEventSubscriptions() {
      return [...subscriptions];
    },
    async setEventThreshold(value) {
      threshold = value;
    },
    async getEventThreshold() {
      return threshold;
    },
    async markThresholdSent(month, total) {
      thresholdSent = { month, total };
    },
    async getThresholdSent() {
      return thresholdSent;
    },
  };
}
