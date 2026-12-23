import { env } from "cloudflare:workers";
import { createRequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import { bindingFor, type Sealed } from "../../src/security/confirmations";
import { userStateFor } from "../../src/state";
import { callTool, confirmationTokenIn, postMcp, readBody } from "../helpers/mcp";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 16, prompt 4 (SECURITY.md R2): destructive tools run only after the user
// confirms, and every way of getting a confirmation wrong is refused with
// nothing changed. remove_member and clear_draft are used because they need
// no Neon database (D1 and a Durable Object), so these tests always run.

type Body = {
  result?: {
    resultType?: string;
    isError?: boolean;
    content?: { type: string; text?: string }[];
    requestState?: string;
    inputRequests?: Record<string, { method: string; params: { mode?: string; message: string; requestedSchema: { properties: Record<string, { type: string; format?: string }>; required?: string[] } } }>;
  };
  error?: { code: number; message: string };
};

const FORM_CLIENT = { elicitation: { form: {} } };

/** One tools/call as a client that CAN show forms, with an optional answer and state. */
async function callAsFormClient(
  token: string,
  name: string,
  args: Record<string, unknown>,
  retry: { inputResponses?: Record<string, unknown>; requestState?: string } = {},
): Promise<Body> {
  const res = await postMcp(
    token,
    "tools/call",
    {
      _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": FORM_CLIENT },
      name,
      arguments: args,
      ...retry,
    },
    name,
  );
  return (await readBody(res)) as unknown as Body;
}

const typed = (text: string) => ({ confirm: { action: "accept", content: { confirm: text } } });
const textOf = (body: Body) => body.result?.content?.[0]?.text ?? "";

async function memberEmails(token: string): Promise<string[]> {
  const res = await callTool(token, "list_company_members");
  const members = (res.result?.structuredContent?.members ?? []) as { email: string }[];
  return members.map((m) => m.email);
}

/** The JSON-RPC error the SDK sends when our verify hook refuses a requestState. */
function expectStateRefused(body: Body): void {
  expect(body.result).toBeUndefined();
  expect(body.error?.code).toBe(-32602);
  expect(body.error?.message).toMatch(/requestState/);
}

describe("confirmations with a form (elicitation)", () => {
  let admin: SignedIn;
  let member: SignedIn;

  beforeAll(async () => {
    admin = await signIn("Confirm Admin");
    member = await signIn("Confirm Member", { joinOrgId: admin.orgId });
  }, 60_000);

  it("asks first, with a form that says what will happen and asks only for the email to be retyped", async () => {
    const asked = await callAsFormClient(admin.token, "remove_member", { email: member.email });
    expect(asked.result?.resultType).toBe("input_required");
    expect(asked.result?.requestState).toMatch(/^v1\./);
    const form = asked.result!.inputRequests!.confirm!;
    expect(form.method).toBe("elicitation/create");
    expect(form.params.message).toContain(member.email);
    expect(form.params.message).toContain("can't be undone");
    // One plain text field. Never a password, token or payment field.
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(["confirm"]);
    expect(form.params.requestedSchema.properties.confirm!.type).toBe("string");
    expect(form.params.requestedSchema.properties.confirm!.format).toBeUndefined();
    // Asking changed nothing.
    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 30_000);

  it("refuses a wrong answer, a decline and an answer without its state, and changes nothing", async () => {
    const args = { email: member.email };
    const { requestState } = (await callAsFormClient(admin.token, "remove_member", args)).result!;

    const wrong = await callAsFormClient(admin.token, "remove_member", args, { requestState, inputResponses: typed("yes") });
    expect(wrong.result?.isError).toBe(true);
    expect(textOf(wrong)).toMatch(/wasn't their email address/);

    const { requestState: second } = (await callAsFormClient(admin.token, "remove_member", args)).result!;
    const declined = await callAsFormClient(admin.token, "remove_member", args, { requestState: second, inputResponses: { confirm: { action: "decline" } } });
    expect(textOf(declined)).toMatch(/declined the confirmation/);

    const missing = await callAsFormClient(admin.token, "remove_member", args, { inputResponses: typed(member.email) });
    expect(missing.result?.isError).toBe(true);
    expect(textOf(missing)).toMatch(/without the sealed state/);

    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 60_000);

  it("refuses a changed (tampered) state before the tool runs", async () => {
    const args = { email: member.email };
    const { requestState } = (await callAsFormClient(admin.token, "remove_member", args)).result!;
    // Flip one character of the signature.
    const last = requestState!.at(-1) === "A" ? "B" : "A";
    expectStateRefused(await callAsFormClient(admin.token, "remove_member", args, { requestState: requestState!.slice(0, -1) + last, inputResponses: typed(member.email) }));
    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 30_000);

  it("refuses a state confirmed for different arguments (another person)", async () => {
    const bystander = await signIn("Confirm Bystander", { joinOrgId: admin.orgId });
    const { requestState } = (await callAsFormClient(admin.token, "remove_member", { email: member.email })).result!;
    const swapped = await callAsFormClient(admin.token, "remove_member", { email: bystander.email }, { requestState, inputResponses: typed(bystander.email) });
    expect(swapped.result?.isError).toBe(true);
    expect(textOf(swapped)).toMatch(/confirmed a different call/);
    expect(await memberEmails(admin.token)).toEqual(expect.arrayContaining([member.email, bystander.email]));
  }, 60_000);

  it("refuses an expired state", async () => {
    // A state sealed exactly as the server seals it (same key, same binding),
    // but with a one-second lifetime, then sent back after it ran out.
    const codec = createRequestStateCodec<Sealed>({ key: env.CONFIRM_STATE_KEY, ttlSeconds: 1, bind: bindingFor(admin) });
    const ctx = { mcpReq: { method: "tools/call" } } as unknown as ServerContext;
    const { requestState: real } = (await callAsFormClient(admin.token, "remove_member", { email: member.email })).result!;
    const payload = JSON.parse(atob(real!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).p as Sealed;
    const shortLived = await codec.mint(payload, ctx);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expectStateRefused(await callAsFormClient(admin.token, "remove_member", { email: member.email }, { requestState: shortLived, inputResponses: typed(member.email) }));
    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 30_000);

  it("refuses a state replayed by another user of the same company, or by a user from another company", async () => {
    const otherAdmin = await signIn("Confirm Second Admin", { joinOrgId: admin.orgId });
    await env.DB.prepare(`update "member" set "role" = 'admin' where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, otherAdmin.userId).run();
    const outsider = await signIn("Confirm Outsider"); // admin of their own company
    const args = { email: member.email };
    const { requestState } = (await callAsFormClient(admin.token, "remove_member", args)).result!;
    expectStateRefused(await callAsFormClient(otherAdmin.token, "remove_member", args, { requestState, inputResponses: typed(member.email) }));
    expectStateRefused(await callAsFormClient(outsider.token, "remove_member", args, { requestState, inputResponses: typed(member.email) }));
    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 60_000);

  it("runs once the user types the email, and refuses the same confirmation a second time", async () => {
    const leaver = await signIn("Confirm Leaver", { joinOrgId: admin.orgId });
    const args = { email: leaver.email };
    const { requestState } = (await callAsFormClient(admin.token, "remove_member", args)).result!;
    const done = await callAsFormClient(admin.token, "remove_member", args, { requestState, inputResponses: typed(`  ${leaver.email.toUpperCase()} `) });
    expect(done.result?.isError).toBeFalsy();
    expect(textOf(done)).toMatch(/^Removed /);
    expect(await memberEmails(admin.token)).not.toContain(leaver.email);

    // They rejoin; the old confirmation must not remove them again.
    await env.DB.prepare(`insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (?, ?, ?, 'member', ?)`)
      .bind(crypto.randomUUID(), admin.orgId, leaver.userId, new Date().toISOString())
      .run();
    const replay = await callAsFormClient(admin.token, "remove_member", args, { requestState, inputResponses: typed(leaver.email) });
    expect(textOf(replay)).toMatch(/already used once/);
    expect(await memberEmails(admin.token)).toContain(leaver.email);
  }, 60_000);

  it("refuses the confirmation of an admin demoted, or removed, between being asked and confirming", async () => {
    // Authority at run time: the role is read again on the confirming call, so
    // a confirmation given while still an admin is worth nothing after a demotion.
    const setRole = (user: SignedIn, role: string) =>
      env.DB.prepare(`update "member" set "role" = ? where "organizationId" = ? and "userId" = ?`).bind(role, admin.orgId, user.userId).run();
    const second = await signIn("Confirm Mid-Run Admin", { joinOrgId: admin.orgId });
    await setRole(second, "admin");
    const target = await signIn("Confirm Mid-Run Target", { joinOrgId: admin.orgId });
    const args = { email: target.email };

    const { requestState } = (await callAsFormClient(second.token, "remove_member", args)).result!;
    await setRole(second, "member");
    const demoted = await callAsFormClient(second.token, "remove_member", args, { requestState, inputResponses: typed(target.email) });
    expect(textOf(demoted)).toMatch(/^Forbidden \(403\)/);

    await setRole(second, "admin");
    const { requestState: beforeRemoval } = (await callAsFormClient(second.token, "remove_member", args)).result!;
    await env.DB.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, second.userId).run();
    const removed = await postMcp(
      second.token,
      "tools/call",
      {
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": FORM_CLIENT },
        name: "remove_member",
        arguments: args,
        requestState: beforeRemoval,
        inputResponses: typed(target.email),
      },
      "remove_member",
    );
    expect(removed.status).toBe(403);
    expect(await memberEmails(admin.token)).toContain(target.email);
  }, 60_000);

  it("a member is refused as before (403), without being asked to confirm anything", async () => {
    const res = await callAsFormClient(member.token, "remove_member", { email: admin.email });
    expect(res.result?.resultType).not.toBe("input_required");
    expect(textOf(res)).toMatch(/^Forbidden \(403\)/);
  }, 30_000);
});

describe("confirmations in two calls (clients without elicitation)", () => {
  let user: SignedIn;

  beforeAll(async () => {
    user = await signIn("Confirm Two Calls");
  }, 60_000);

  it("answers 'Confirmation needed' with a token first, and clears the draft only on the second call", async () => {
    // Put a draft straight into the user's Durable Object (add_to_draft would check names in Neon).
    await userStateFor(user).updateDraft({ customer: "two-calls@example.com", lines: [{ product: "Widget", quantity: 2 }] });
    const first = await callTool(user.token, "clear_draft");
    const token = confirmationTokenIn(first);
    expect(token).toMatch(/^v1\./);
    expect(textOf(first as Body)).toMatch(/type the word DISCARD/);
    expect((await callTool(user.token, "view_draft")).result?.structuredContent?.has_draft).toBe(true);

    const done = await callTool(user.token, "clear_draft", { confirmation_token: token, confirm_text: "discard" });
    expect(done.result?.structuredContent).toEqual({ cleared: true });
  }, 60_000);

  it("refuses a confirmation for a draft that changed after the user confirmed it", async () => {
    await userStateFor(user).updateDraft({ customer: "two-calls@example.com", lines: [{ product: "Widget", quantity: 2 }] });
    const token = confirmationTokenIn(await callTool(user.token, "clear_draft"));
    await userStateFor(user).updateDraft({ lines: [{ product: "Gadget", quantity: 5 }] });
    const refused = await callTool(user.token, "clear_draft", { confirmation_token: token, confirm_text: "DISCARD" });
    expect(textOf(refused as Body)).toMatch(/for a different call/);
    expect((await callTool(user.token, "view_draft")).result?.structuredContent?.has_draft).toBe(true);
  }, 60_000);
});

describe("two-call refusals (remove_member)", () => {
  let admin: SignedIn;
  let member: SignedIn;
  let outsider: SignedIn;

  beforeAll(async () => {
    admin = await signIn("Two Call Admin");
    member = await signIn("Two Call Member", { joinOrgId: admin.orgId });
    outsider = await signIn("Two Call Outsider");
  }, 60_000);

  const firstToken = async () => confirmationTokenIn(await callTool(admin.token, "remove_member", { email: member.email }))!;

  it("refuses a missing confirm_text, a wrong one, a changed token and another company's token", async () => {
    const token = await firstToken();
    expect(textOf((await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: token })) as Body)).toMatch(/confirm_text must be exactly what the user typed/);
    expect(textOf((await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: token, confirm_text: "ok" })) as Body)).toMatch(/confirm_text/);
    const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    expect(textOf((await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: tampered, confirm_text: member.email })) as Body)).toMatch(/was changed|isn't one this server issued/);
    // The outsider replays the admin's token to remove someone from THEIR company:
    // it was sealed for another user and company, so it is refused before anything else.
    const outsidersMember = await signIn("Two Call Outsider's Member", { joinOrgId: outsider.orgId });
    expect(textOf((await callTool(outsider.token, "remove_member", { email: outsidersMember.email, confirmation_token: token, confirm_text: outsidersMember.email })) as Body)).toMatch(/another user or for another company/);
    expect(await memberEmails(outsider.token)).toContain(outsidersMember.email);
    expect(await memberEmails(admin.token)).toContain(member.email);
  }, 60_000);

  it("refuses a form's state used as a two-call token, and a token for other arguments", async () => {
    const formState = (await callAsFormClient(admin.token, "remove_member", { email: member.email })).result!.requestState!;
    expect(textOf((await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: formState, confirm_text: member.email })) as Body)).toMatch(/wasn't issued for this kind/);
    const forAdmin = confirmationTokenIn(await callTool(admin.token, "remove_member", { email: admin.email }));
    // The last admin can't be removed, so that call refuses before asking: no token.
    expect(forAdmin).toBeNull();
    const token = await firstToken();
    const other = await signIn("Two Call Other", { joinOrgId: admin.orgId });
    expect(textOf((await callTool(admin.token, "remove_member", { email: other.email, confirmation_token: token, confirm_text: other.email })) as Body)).toMatch(/for a different call/);
    expect(await memberEmails(admin.token)).toEqual(expect.arrayContaining([member.email, other.email]));
  }, 60_000);

  it("works once with the right answer, and refuses the same token again", async () => {
    const token = await firstToken();
    const done = await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: token, confirm_text: member.email });
    expect(done.result?.isError).toBeFalsy();
    expect(await memberEmails(admin.token)).not.toContain(member.email);
    const again = await callTool(admin.token, "remove_member", { email: member.email, confirmation_token: token, confirm_text: member.email });
    // They are no longer a member, so the call stops before the token is looked at.
    expect(again.result?.isError).toBe(true);
  }, 60_000);
});
