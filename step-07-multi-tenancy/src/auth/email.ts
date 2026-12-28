// Step 07 development/test email delivery adapter.
//
// The server sends NO email itself and configures NO production provider. This adapter satisfies Better Auth's
// `emailVerification.sendVerificationEmail` hook by CAPTURING the verification message in memory (and emitting nothing
// to any inbox). It is for local development and tests only.
//
// SAFETY:
//   - We store only what a test/dev needs to inspect: recipient email, the verification URL, token, time. We never
//     store secrets beyond the verification token Better Auth already passed us, never log it, never send it anywhere,
//     and never expose it in any API/tool. A PRODUCTION deployment MUST replace this with a real email provider
//     (`sendVerificationEmail` -> your provider) AND set the relevant secrets; nothing here claims production delivery.
//   - Nothing crosses tenants; this is not company data. Not persisted; reset on restart.
import type { BetterAuthOptions } from "better-auth";

export interface VerificationEmailData {
  user: { id: string; email: string; name?: string | null; [k: string]: unknown };
  url: string;   // Better Auth builds `${baseURL}/verify-email?token=...&callbackURL=...`
  token: string; // verification token Better Auth signed; treat as a secret; never log
}

export interface CapturedVerificationEmail {
  to: string;
  url: string;
  token: string;
  capturedAt: string;
}

export type SendVerificationEmail = NonNullable<NonNullable<BetterAuthOptions["emailVerification"]>["sendVerificationEmail"]>;

/** In-memory sink for dev/test. Not a production email provider. */
export class DevEmailCapture {
  readonly messages: CapturedVerificationEmail[] = [];
  async sendVerificationEmail(data: VerificationEmailData): Promise<void> {
    this.messages.push({
      to: data.user.email.toLowerCase(),
      url: data.url,
      token: data.token,
      capturedAt: new Date().toISOString(),
    });
  }
  clear(): void { this.messages.length = 0; }
  /** Most recent message captured for an address (case-insensitive), if any. */
  lastFor(email: string): CapturedVerificationEmail | undefined {
    const e = email.toLowerCase();
    for (let i = this.messages.length - 1; i >= 0; i--) { const m = this.messages[i]; if (m && m.to === e) return m; }
    return undefined;
  }
}

/** Shared dev/test capture wired into the real `createAuth`. NOT production email delivery. */
export const devEmailCapture = new DevEmailCapture();

/** Better Auth `emailVerification.sendVerificationEmail` implementation (captures only; no provider). */
export const captureVerificationEmail: SendVerificationEmail = async (data) => {
  await devEmailCapture.sendVerificationEmail(data as unknown as VerificationEmailData);
};

