// Step 07 browser invitation acceptance.
//
// The MCP connector's OAuth token is NOT a browser session. Accepting an invitation is a browser action on a
// SIGNED-IN page of this server: Better Auth's organization plugin exposes POST /organization/accept-invitation,
// which itself re-checks, on the real auth database, that:
//   - there is an active signed-in session (otherwise UNAUTHORIZED),
//   - the invitation exists, is `pending`, and has NOT expired (otherwise INVITATION_NOT_FOUND),
//   - invitation.email (lower-cased) === session.user.email (lower-cased) (otherwise YOU_ARE_NOT_THE_RECIPIENT...),
//   - the session user's email is verified (when organization.requireEmailVerificationOnInvitation is on),
//   - no organization/user id can be injected: the caller may only name WHICH invitation id to accept; the target
//     company is read from the stored invitation row, and the member created is the session user. (No tool here.)
// This server sends NO email; the admin hands the invitee the invitation id / link out of band.
//
// This wrapper is thin on purpose: it never weakens those checks, it only forwards the request's own cookies and
// maps Better Auth's APIError to a stable result. It must never be reachable with the connector OAuth token.
/** Minimal shape we need; works with the real `AppAuth` and with a test `betterAuth(...)` instance. */
export type AuthWithAcceptInvitation = { api: object };

export const ACCEPT_INVITATION_PAGE = "/accept-invitation"; // browser page (this server)
export const ACCEPT_INVITATION_API = "/api/auth/organization/accept-invitation"; // Better Auth endpoint used by the page

export type AcceptInvitationOutcome =
  | { ok: true; organizationId: string; memberId: string | null }
  | { ok: false; status: number; code: string; message: string };

// Better Auth `APIError`: `status` is a name string ("UNAUTHORIZED"/"FORBIDDEN"/"BAD_REQUEST") OR number; `statusCode`
// is the numeric HTTP code; `body.code` is the stable machine code; `body.message` is human-safe.
interface ApiErrorShape { status?: number | string; statusCode?: number; body?: { message?: string; code?: string }; message?: string }

function isApiError(e: unknown): e is ApiErrorShape {
  return typeof e === "object" && e !== null && ("body" in e || "status" in e || "statusCode" in e || "message" in e);
}

/**
 * Accept one invitation for the SIGNED-IN browser user. `headers` must carry that user's session cookies (and must
 * NOT be the connector OAuth token). `invitationId` is the only caller-supplied value; it selects which stored
 * invitation to accept, it cannot choose a company or a user. Returns a stable outcome; never throws APIError.
 */
export async function handleAcceptInvitation(
  auth: AuthWithAcceptInvitation,
  opts: { invitationId: string; headers: Headers },
): Promise<AcceptInvitationOutcome> {
  const invitationId = (opts.invitationId ?? "").trim();
  if (!invitationId) return { ok: false, status: 400, code: "INVITATION_ID_REQUIRED", message: "An invitation id is required." };
  try {
    // `authOptions()` returns the wide `BetterAuthOptions`, so the organization plugin's `acceptInvitation` isn't in
    // the inferred `auth.api` type; it IS registered at runtime (organization plugin). Cast to its exact signature.
    const accept = (auth.api as unknown as {
      acceptInvitation: (input: { body: { invitationId: string }; headers: Headers }) => Promise<unknown>;
    }).acceptInvitation;
    const result = await accept({ body: { invitationId }, headers: opts.headers });
    const invitation = (result as { invitation?: { organizationId?: string } }).invitation;
    const member = (result as { member?: { id?: string; organizationId?: string } }).member;
    const organizationId = invitation?.organizationId ?? member?.organizationId ?? "";
    return { ok: true, organizationId, memberId: member?.id ?? null };
  } catch (e) {
    if (isApiError(e)) {
      // numeric HTTP code: `statusCode`, else numeric `status`, else map the name string, else 400.
      const named: Record<string, number> = { UNAUTHORIZED: 401, FORBIDDEN: 403, BAD_REQUEST: 400 };
      const numeric =
        typeof e.statusCode === "number" ? e.statusCode
        : typeof e.status === "number" ? e.status
        : typeof e.status === "string" && named[e.status] !== undefined ? named[e.status]
        : 400;
      // honest status classes only: 401 unauthenticated, 403 forbidden, 400 invalid/expired/not found
      const safeStatus = numeric === 401 || numeric === 403 || numeric === 400 ? numeric : 400;
      const code = e.body?.code ?? (safeStatus === 401 ? "UNAUTHORIZED" : safeStatus === 403 ? "FORBIDDEN" : "INVITATION_NOT_FOUND");
      const message = e.body?.message ?? e.message ?? "Could not accept invitation.";
      return { ok: false, status: safeStatus, code, message };
    }
    return { ok: false, status: 400, code: "INVITATION_NOT_FOUND", message: "Could not accept invitation." };
  }
}

