import { describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES_META_KEY, type InputRequiredResult, type ServerContext } from "@modelcontextprotocol/server";
import { requireConfirmation, verifyConfirmRequestState } from "../src/confirm";
import { tenantStorage } from "../src/identity";
import type { TenantContext } from "../src/tenant";

// requireConfirmation can also return a plain CallToolResult (the
// no-elicitation fallback - see src/confirm.ts): every fake below declares
// full elicitation support except mcpReqWithoutElicitation(), used only by
// that fallback's own describe block. Narrows the type for the
// elicitation-path tests rather than asserting with `!`.
function expectInputRequired(result: Awaited<ReturnType<typeof requireConfirmation>>): InputRequiredResult {
  if (!result || !("resultType" in result)) {
    throw new Error("Expected an input_required result, got a plain CallToolResult or null.");
  }
  return result;
}

function ctxFor(orgId: string, userId: string): TenantContext {
  return { orgId, userId, role: "admin", tier: "shared" };
}

// A minimal stand-in for ServerContext, enough to exercise the real
// codec exactly as the SDK calls it on a retry - requireConfirmation and
// mint() only ever read mcpReq.inputResponses/requestState/envelope, and
// the bind callback in src/confirm.ts ignores the ctx argument entirely in
// favor of getTenantContext(), so the rest of this shape is never read.
// Declares full elicitation support by default (every test below exercises
// a client that CAN do interactive confirmation, unless it explicitly opts
// out via `elicitation: undefined`) - a real client almost always can, and
// the no-capability fallback has its own dedicated describe block.
function fakeServerContext(
  inputResponses: Record<string, unknown> | undefined,
  state: unknown,
  elicitation: { url?: boolean } | undefined = {},
): ServerContext {
  return {
    mcpReq: {
      id: 1,
      method: "tools/call",
      inputResponses,
      requestState: () => state,
      envelope: { [CLIENT_CAPABILITIES_META_KEY]: elicitation ? { elicitation } : {} },
      signal: new AbortController().signal,
      send: async () => {},
      notify: async () => {},
    },
  } as unknown as ServerContext;
}

function mcpReqWithoutState() {
  return fakeServerContext(undefined, undefined) as Parameters<typeof requireConfirmation>[0];
}

function mcpReqWith(state: unknown, inputResponses: Record<string, unknown>) {
  return fakeServerContext(inputResponses, state) as Parameters<typeof requireConfirmation>[0];
}

function mcpReqWithoutElicitation() {
  return fakeServerContext(undefined, undefined, undefined) as Parameters<typeof requireConfirmation>[0];
}

describe("remove_member confirmation: sealed requestState", () => {
  it("a first call with no prior confirmation asks for one, instead of proceeding", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const result = expectInputRequired(
        await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "x@example.com" }, "Remove x?"),
      );
      expect(result.resultType).toBe("input_required");
      expect(result.requestState).toBeTruthy();
    });
  });

  it("a confirmation minted for different arguments does not confirm this call", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const first = await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com" }, "Remove a?");
      const state = expectInputRequired(first).requestState!;

      // The same requestState string, decoded by the SDK's own verify
      // hook on the "retry" - but the retry is for a DIFFERENT email.
      const decoded = await verifyConfirmRequestState(state, {});
      const retryMcp = mcpReqWith(decoded, { confirm: { action: "accept", content: { confirmed: true } } });
      const second = await requireConfirmation(retryMcp, "remove_member", { email: "b@example.com" }, "Remove b?");
      expect(second).not.toBeNull(); // asked again, not proceeded
    });
  });

  it("a matching confirmation for the right tool, args and company lets the call through", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const first = await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com" }, "Remove a?");
      const state = expectInputRequired(first).requestState!;

      const decoded = await verifyConfirmRequestState(state, {});
      // The real wire shape of an accepted elicitation response, per
      // acceptedContent/inputResponse's own runtime (not a plain
      // { confirm: { confirmed: true } } - that's just the schema's
      // payload, nested one level deeper under action/content).
      const retryMcp = mcpReqWith(decoded, { confirm: { action: "accept", content: { confirmed: true } } });
      const second = await requireConfirmation(retryMcp, "remove_member", { email: "a@example.com" }, "Remove a?");
      expect(second).toBeNull(); // null means "proceed"
    });
  });

  it("a requestState minted in one company is refused when verified as another company's", async () => {
    let state = "";
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const first = await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com" }, "Remove a?");
      state = expectInputRequired(first).requestState!;
    });

    await tenantStorage.run(ctxFor("company-b", "admin-1"), async () => {
      await expect(verifyConfirmRequestState(state, {})).rejects.toThrow();
    });
  });

  it("a requestState minted by one user is refused when verified as another user in the same company", async () => {
    let state = "";
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const first = await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com" }, "Remove a?");
      state = expectInputRequired(first).requestState!;
    });

    await tenantStorage.run(ctxFor("company-a", "admin-2"), async () => {
      await expect(verifyConfirmRequestState(state, {})).rejects.toThrow();
    });
  });

  it("an expired requestState is refused", async () => {
    vi.useFakeTimers();
    try {
      let state = "";
      await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
        const first = await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com" }, "Remove a?");
        state = expectInputRequired(first).requestState!;
      });

      vi.advanceTimersByTime(301_000); // past the 300s ttlSeconds in src/confirm.ts

      await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
        await expect(verifyConfirmRequestState(state, {})).rejects.toThrow();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("remove_member confirmation: plain two-call fallback (no elicitation)", () => {
  it("confirmed: true on the call itself proceeds immediately, without minting a requestState", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const result = await requireConfirmation(
        mcpReqWithoutState(),
        "remove_member",
        { email: "a@example.com", confirmed: true },
        "Remove a?",
      );
      expect(result).toBeNull(); // null means "proceed", same as an accepted elicitation
    });
  });

  it("confirmed: false (or omitted) still asks for confirmation, exactly like before", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const result = expectInputRequired(
        await requireConfirmation(mcpReqWithoutState(), "remove_member", { email: "a@example.com", confirmed: false }, "Remove a?"),
      );
      expect(result.resultType).toBe("input_required");
    });
  });

  // This is the exact bug a real client hit live: a client that doesn't
  // declare the elicitation capability got a hard crash
  // (MissingRequiredClientCapabilityError) from the first version of this
  // fix, which only wrapped inputRequired() in a try/catch - that call
  // never actually throws (it's a pure data builder), so the catch never
  // ran. This test is what would have caught that regression: it asserts
  // a plain CallToolResult, never an input_required one, for a client that
  // never declares elicitation support at all.
  it("a client that never declares elicitation support gets the plain-text fallback, not input_required", async () => {
    await tenantStorage.run(ctxFor("company-a", "admin-1"), async () => {
      const result = await requireConfirmation(mcpReqWithoutElicitation(), "remove_member", { email: "a@example.com" }, "Remove a?");
      expect(result).not.toBeNull();
      expect(result && "resultType" in result).toBe(false);
      expect((result as { content: { text: string }[] }).content[0]!.text).toContain('"confirmed": true');
    });
  });
});
