import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { sweepUnpublishedEvents } from "../../src/events/consumer";
import { callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 15, prompt 4: events are written to the outbox in the same transaction
// as the order that causes them. Against your Neon dev branch; skipped without .env.
const url = env.TEST_OWNER_DATABASE_URL;

type EventRow = { name: string; data: Record<string, unknown>; user_id: string; published_at: Date | null };
const eventsOf = (orgId: string) =>
  withDb(url, async (db) => (await db.query<EventRow>("select name, data, user_id, published_at from events where org_id = $1 order by seq", [orgId])).rows);

const today = new Date().toISOString().slice(0, 10);

let admin: SignedIn;

describe.skipIf(!url)("event outbox", () => {
  beforeAll(async () => {
    admin = await signIn("Events Co admin");
    await seedCompany(url, admin.orgId);
  });

  afterAll(async () => {
    if (!admin) return;
    await removeCompany(url, admin.orgId);
    await withDb(url, (db) => db.query("delete from company_settings where org_id = $1", [admin.orgId]));
  });

  it("writes order.created with the order, without the customer's email", async () => {
    const res = await callTool(admin.token, "create_order", { customer: "Harbor Street Mart", items: [{ product: "Barcode Scanner", quantity: 2 }], order_date: today });
    expect(res.result?.isError).toBeFalsy();
    const order = res.result?.structuredContent as { order_number: string; total: number };

    const events = await eventsOf(admin.orgId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      name: "order.created",
      user_id: admin.userId,
      data: { order_number: order.order_number, order_date: today, customer_name: "Harbor Street Mart", total: order.total, item_count: 1 },
    });
    expect(JSON.stringify(events[0]!.data)).not.toMatch(/@/);
  });

  it("writes no event when the order is rolled back", async () => {
    const before = (await eventsOf(admin.orgId)).length;
    const res = await callTool(admin.token, "create_order", { customer: "Nobody At All", items: [{ product: "Barcode Scanner", quantity: 1 }] });
    expect(res.result?.isError).toBe(true);
    expect(await eventsOf(admin.orgId)).toHaveLength(before);
  });

  it("sends sales.threshold_reached once per month and target, from the order that reaches it", async () => {
    // No target yet: orders send only order.created.
    expect((await eventsOf(admin.orgId)).filter((e) => e.name === "sales.threshold_reached")).toHaveLength(0);

    const set = await callTool(admin.token, "update_company_settings", { monthly_sales_target: 1 });
    expect(set.result?.structuredContent).toMatchObject({ monthly_sales_target: 1 });

    const first = await callTool(admin.token, "create_order", { customer: "Harbor Street Mart", items: [{ product: "USB-C Cable 1m", quantity: 1 }], order_date: today });
    const second = await callTool(admin.token, "create_order", { customer: "Harbor Street Mart", items: [{ product: "USB-C Cable 1m", quantity: 1 }], order_date: today });
    expect(first.result?.isError).toBeFalsy();
    expect(second.result?.isError).toBeFalsy();

    const reached = (await eventsOf(admin.orgId)).filter((e) => e.name === "sales.threshold_reached");
    expect(reached).toHaveLength(1);
    expect(reached[0]!.data).toMatchObject({
      month: today.slice(0, 7),
      threshold: 1,
      order_number: (first.result?.structuredContent as { order_number: string }).order_number,
    });

    // 0 removes the target again.
    const off = await callTool(admin.token, "update_company_settings", { monthly_sales_target: 0 });
    expect(off.result?.structuredContent).toMatchObject({ monthly_sales_target: null });
  });

  it("delivers each event through the queue and marks it published", async () => {
    // The local queue really delivers to the Worker's queue() handler, which
    // (with no webhook subscribers) marks the event published.
    await expect.poll(async () => (await eventsOf(admin.orgId)).every((e) => e.published_at !== null), { timeout: 15_000, interval: 500 }).toBe(true);
  });

  it("the sweep queues an event whose queue send was lost after COMMIT", async () => {
    // As if the Worker stopped right after COMMIT: an event in the outbox,
    // 5 minutes old, never queued.
    const eventId = crypto.randomUUID();
    await withDb(url, (db) =>
      db.query(
        `insert into events (org_id, event_id, name, data, occurred_at, user_id, request_id)
         values ($1, $2, 'order.created', $3::jsonb, now() - interval '5 minutes', $4, 'lost-send')`,
        [admin.orgId, eventId, JSON.stringify({ order_number: "SO-99998", order_date: today, customer_name: "Lost Send Ltd", total: 1, item_count: 1 }), admin.userId],
      ),
    );
    expect(await sweepUnpublishedEvents(env)).toBeGreaterThanOrEqual(1);
    const published = () => withDb(url, async (db) => (await db.query("select published_at from events where event_id = $1", [eventId])).rows[0]?.published_at);
    await expect.poll(published, { timeout: 15_000, interval: 500 }).not.toBeNull();
  });
});
