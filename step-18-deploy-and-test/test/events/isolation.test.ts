import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { deliverEvent } from "../../src/events/consumer";
import { companyEventsFor, type EventMessage } from "../../src/events/publish";
import type { WebhookDeps } from "../../src/events/webhook";
import { callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";
import { rpc } from "../helpers/skills";

// Step 15, prompt 6: events and subscriptions never cross companies, and a
// duplicate delivery is ignored. Against your Neon dev branch; skipped without .env.
//
// Events here are written straight into the outbox (as the owner), not through
// create_order, so the local queue never picks them up: these tests drive the
// consumer themselves, with fake DNS and a fake fetch, and no real network.
const url = env.TEST_OWNER_DATABASE_URL;
const today = new Date().toISOString().slice(0, 10);
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

let a: SignedIn;
let b: SignedIn;

/** Writes one order.created event for `who`, as if their order had just committed. Returns its ID. */
async function outboxEvent(who: SignedIn, orderNumber: string): Promise<string> {
  const eventId = crypto.randomUUID();
  await withDb(url, (db) =>
    db.query(`insert into events (org_id, event_id, name, data, user_id, request_id) values ($1, $2, 'order.created', $3::jsonb, $4, 'isolation-test')`, [
      who.orgId,
      eventId,
      JSON.stringify({ order_number: orderNumber, order_date: today, customer_name: `${who.orgId} customer`, total: 10, item_count: 1 }),
      who.userId,
    ]),
  );
  return eventId;
}

const message = (who: SignedIn, eventId: string, orgId = who.orgId): EventMessage => ({
  v: 1,
  eventId,
  name: "order.created",
  tenant: { orgId, userId: who.userId, requestId: "isolation-test" },
});

/** A fake network: every host resolves to a public address; each POST is recorded, then answered by `status(url)`. */
function network(status: (url: string) => number = () => 200) {
  const posts: { url: string; webhookId: string; body: Record<string, unknown> }[] = [];
  const deps: WebhookDeps = {
    resolve: async () => ["93.184.215.14"],
    now: () => Date.now(),
    fetch: async (input, init) => {
      const req = new Request(input as string, init);
      posts.push({ url: req.url, webhookId: req.headers.get("webhook-id")!, body: (await req.json()) as Record<string, unknown> });
      return new Response(null, { status: status(req.url) });
    },
  };
  return { deps, posts };
}

const subscribe = (who: SignedIn, hook: string) =>
  companyEventsFor(who).subscribe({ userId: who.userId, name: "order.created", args: "{}", url: hook, secret: SECRET, ttlMs: 3_600_000 });

describe.skipIf(!url)("events never cross companies", () => {
  beforeAll(async () => {
    [a, b] = await Promise.all([signIn("Isolation A admin"), signIn("Isolation B admin")]);
    await Promise.all([seedCompany(url, a.orgId), seedCompany(url, b.orgId)]);
  });
  afterAll(async () => {
    await Promise.all([a && removeCompany(url, a.orgId), b && removeCompany(url, b.orgId)]);
  });

  it("a poll and list_recent_events show only the caller's company's events, even from the very first cursor", async () => {
    const aEvent = await outboxEvent(a, "SO-90001");
    const bEvent = await outboxEvent(b, "SO-90002");

    // e1.0 is "from the beginning of time": every event this company can see.
    const polledB = await rpc<{ events: { eventId: string }[] }>(b.token, "events/poll", { name: "order.created", cursor: "e1.0" });
    const idsB = polledB.result!.events.map((e) => e.eventId);
    expect(idsB).toContain(bEvent);
    expect(idsB).not.toContain(aEvent);

    const listedB = await callTool(b.token, "list_recent_events", { limit: 50 });
    const listed = listedB.result?.structuredContent as { events: { eventId: string; data: { customer_name: string } }[] };
    expect(listed.events.map((e) => e.eventId)).toContain(bEvent);
    expect(listed.events.map((e) => e.eventId)).not.toContain(aEvent);
    expect(JSON.stringify(listedB.result)).not.toContain(a.orgId);

    const listedA = (await callTool(a.token, "list_recent_events", { limit: 50 })).result?.structuredContent as { events: { eventId: string }[] };
    expect(listedA.events.map((e) => e.eventId)).toEqual([aEvent]);
  });

  it("delivers a company's event only to that company's webhook subscribers", async () => {
    await subscribe(a, "https://hooks.a.example.com/events");
    await subscribe(b, "https://hooks.b.example.com/events");
    const aEvent = await outboxEvent(a, "SO-90003");

    const { deps, posts } = network();
    expect(await deliverEvent(message(a, aEvent), env, deps)).toBe("done");
    expect(posts.map((p) => p.url)).toEqual(["https://hooks.a.example.com/events"]);
    expect(posts[0]!.body).toMatchObject({ eventId: aEvent, name: "order.created", data: { order_number: "SO-90003" } });
  });

  it("a message that claims another company's event is dropped, and nobody is sent anything", async () => {
    const aEvent = await outboxEvent(a, "SO-90004");
    const { deps, posts } = network();
    // B's envelope, A's event ID: the outbox read runs as B, and finds nothing.
    expect(await deliverEvent(message(b, aEvent, b.orgId), env, deps)).toBe("dropped");
    expect(posts).toEqual([]);
  });

  it("a subscriber who left the company gets nothing, and their subscriptions end", async () => {
    const ghost = { ...a, userId: "user-who-left-the-company" };
    await subscribe(ghost, "https://hooks.ghost.example.com/events");
    const aEvent = await outboxEvent(a, "SO-90005");
    const { deps, posts } = network();
    await deliverEvent(message(a, aEvent), env, deps);
    expect(posts.map((p) => p.url)).not.toContain("https://hooks.ghost.example.com/events");
    expect(await companyEventsFor(a).subscriptionsOf(ghost.userId)).toEqual([]);
  });

  // Step 16: only admins may subscribe, so a demotion ends subscriptions just as
  // a removal does, checked right before the send (authority at run time).
  it("a subscriber who was demoted to member gets nothing, and their subscriptions end", async () => {
    const second = await signIn("Isolation A second admin", { joinOrgId: a.orgId });
    await env.DB.prepare(`update "member" set "role" = 'admin' where "organizationId" = ? and "userId" = ?`).bind(a.orgId, second.userId).run();
    await subscribe(second, "https://hooks.demoted.example.com/events");
    await env.DB.prepare(`update "member" set "role" = 'member' where "organizationId" = ? and "userId" = ?`).bind(a.orgId, second.userId).run();

    const aEvent = await outboxEvent(a, "SO-90006");
    const { deps, posts } = network();
    await deliverEvent(message(a, aEvent), env, deps);
    expect(posts.map((p) => p.url)).not.toContain("https://hooks.demoted.example.com/events");
    expect(posts.map((p) => p.url)).toContain("https://hooks.a.example.com/events"); // the admin still gets it
    expect(await companyEventsFor(a).subscriptionsOf(second.userId)).toEqual([]);
  });

  it("refuses webhook subscriptions it can't check, arguments that name anything, and push", async () => {
    const bad = async (method: string, params: Record<string, unknown>) => (await rpc(a.token, method, params)).error;
    expect(await bad("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "http://hooks.example.com/x", secret: SECRET } })).toMatchObject({ code: -32602 });
    expect(await bad("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://169.254.169.254/x", secret: SECRET } })).toMatchObject({ code: -32602 });
    expect(await bad("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: "short" } })).toMatchObject({ code: -32602 });
    expect(await bad("events/poll", { name: "order.created", arguments: { org_id: b.orgId }, cursor: null })).toMatchObject({ code: -32602 });
    expect(await bad("events/poll", { name: "orders.deleted", cursor: null })).toMatchObject({ code: -32023 });
    expect(await bad("events/stream", { name: "order.created", cursor: null })).toMatchObject({ code: -32026 });
  });
});

describe.skipIf(!url)("a duplicate delivery is ignored", () => {
  let c: SignedIn;
  beforeAll(async () => {
    c = await signIn("Duplicates Co admin");
  });
  afterAll(async () => {
    if (c) await removeCompany(url, c.orgId);
  });

  it("the same message twice sends once", async () => {
    await subscribe(c, "https://hooks.c.example.com/one");
    const eventId = await outboxEvent(c, "SO-90010");
    const { deps, posts } = network();
    expect(await deliverEvent(message(c, eventId), env, deps)).toBe("done");
    expect(await deliverEvent(message(c, eventId), env, deps)).toBe("done");
    expect(posts.filter((p) => p.body.eventId === eventId)).toHaveLength(1);
  });

  it("a retry after a partial failure sends only to the subscriber that missed it, with the same webhook-id", async () => {
    await subscribe(c, "https://hooks.c.example.com/flaky");
    const eventId = await outboxEvent(c, "SO-90011");
    let flakyUp = false;
    const { deps, posts } = network((u) => (u.endsWith("/flaky") && !flakyUp ? 503 : 200));

    // First try: /one gets it, /flaky is down, so the message is retried.
    expect(await deliverEvent(message(c, eventId), env, deps)).toBe("retry");
    // Second try: /flaky is back. /one must not get it again.
    flakyUp = true;
    expect(await deliverEvent(message(c, eventId), env, deps)).toBe("done");

    const mine = posts.filter((p) => p.body.eventId === eventId);
    expect(mine.filter((p) => p.url.endsWith("/one"))).toHaveLength(1);
    expect(mine.filter((p) => p.url.endsWith("/flaky"))).toHaveLength(2);
    // Every copy of one event has the same webhook-id, so a receiver can drop repeats itself.
    expect(new Set(mine.map((p) => p.webhookId))).toEqual(new Set([`msg_${eventId}`]));
  });

  it("an already published event is not delivered again", async () => {
    const eventId = await outboxEvent(c, "SO-90012");
    const { deps, posts } = network();
    await deliverEvent(message(c, eventId), env, deps);
    const before = posts.length;
    await deliverEvent(message(c, eventId), env, deps);
    expect(posts.length).toBe(before);
    const [row] = (await withDb(url, (db) => db.query("select published_at from events where event_id = $1", [eventId]))).rows;
    expect(row.published_at).not.toBeNull();
  });
});
