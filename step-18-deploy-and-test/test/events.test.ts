import { describe, expect, it } from "vitest";
import type { Auth } from "../src/auth";
import type { Database, Row } from "../src/db";
import type { Identity } from "../src/identity";
import { INSERT_EVENT_SQL, LIST_RECENT_EVENTS_SQL, processEventMessage, type EventMessage } from "../src/events";

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const otherOrg = "org_bright";

function eventDb() {
  const rows: { org_id: string; event_id: string; name: string; payload: unknown; created_at: string }[] = [];
  const seen = new Set<string>();

  const db: Database = {
    async forTenant(tenantOrgId, work) {
      const session = {
        orgId: tenantOrgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          if (text === INSERT_EVENT_SQL) {
            const orgId = String(params[0]);
            const eventId = String(params[1]);
            if (seen.has(eventId)) return [] as unknown as T[];
            seen.add(eventId);
            rows.push({
              org_id: orgId,
              event_id: eventId,
              name: String(params[2]),
              payload: JSON.parse(String(params[3])),
              created_at: String(params[5]),
            });
            return [{ event_id: eventId }] as unknown as T[];
          }
          if (text === LIST_RECENT_EVENTS_SQL) {
            const filterOrg = String(params[0]);
            return rows
              .filter((r) => r.org_id === filterOrg)
              .map((r) => ({ event_id: r.event_id, name: r.name, created_at: r.created_at, payload: r.payload })) as unknown as T[];
          }
          return [] as T[];
        },
      };
      return work(session as any);
    },
  };
  return { db, rows, seen };
}

const authWith = (members: { organizationId: string; role: string }[]): Auth =>
  ({ $context: Promise.resolve({ adapter: { findMany: async () => members } }) }) as unknown as Auth;

const memberOfStockroom = authWith([{ organizationId: identity.orgId, role: "owner" }]);
const memberOfOther = authWith([{ organizationId: otherOrg, role: "owner" }]);

const message = (overrides: Partial<EventMessage> = {}): EventMessage => ({
  orgId: identity.orgId,
  orgName: identity.orgName,
  userId: identity.userId,
  requestId: "req-1",
  eventId: "evt-1",
  name: "order.created",
  payload: { order_id: "ord-1", total: 100 },
  createdAt: "2026-12-03T10:00:00.000Z",
  ...overrides,
});

describe("processEventMessage", () => {
  it("stores an event for its company", async () => {
    const { db, rows } = eventDb();
    const outcome = await processEventMessage({ auth: memberOfStockroom, db }, message());
    expect(outcome).toMatchObject({ status: "handled", duplicate: false });
    expect(rows).toHaveLength(1);
  });

  it("ignores a duplicate delivery", async () => {
    const { db, rows } = eventDb();
    await processEventMessage({ auth: memberOfStockroom, db }, message());
    const second = await processEventMessage({ auth: memberOfStockroom, db }, message());
    expect(second).toMatchObject({ status: "handled", duplicate: true });
    expect(rows).toHaveLength(1);
  });

  it("refuses an event when the user is no longer a member", async () => {
    const { db, rows } = eventDb();
    const outcome = await processEventMessage({ auth: authWith([]), db }, message());
    expect(outcome).toMatchObject({ status: "refused" });
    expect(rows).toHaveLength(0);
  });

  it("skips a malformed message", async () => {
    const { db } = eventDb();
    const outcome = await processEventMessage({ auth: memberOfStockroom, db }, message({ eventId: "" }));
    expect(outcome).toEqual({ status: "skipped", reason: "missing" });
  });

  it("never lets one company see another company's events", async () => {
    const { db } = eventDb();
    await processEventMessage({ auth: memberOfStockroom, db }, message({ eventId: "evt-a", orgId: identity.orgId }));
    await processEventMessage(
      { auth: memberOfOther, db },
      message({ eventId: "evt-b", orgId: otherOrg, orgName: "Bright", userId: "user_bilal" }),
    );

    const acmeEvents = await db.forTenant(identity.orgId, async ({ query }) =>
      query(LIST_RECENT_EVENTS_SQL, [identity.orgId, 20]),
    );
    const brightEvents = await db.forTenant(otherOrg, async ({ query }) =>
      query(LIST_RECENT_EVENTS_SQL, [otherOrg, 20]),
    );

    expect(acmeEvents.map((r: any) => r.event_id)).toEqual(["evt-a"]);
    expect(brightEvents.map((r: any) => r.event_id)).toEqual(["evt-b"]);
  });
});
