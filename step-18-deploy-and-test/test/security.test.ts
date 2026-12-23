import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { safePostgresErrorSummary } from "../src/postgres";
import { safeSettingsErrorSummary } from "../src/company-settings";

describe("security hardening", () => {
  it("does not reflect markup from the sign-in redirect (R1)", async () => {
    const payload = "/</script><script>alert(1)</script>";
    const response = await exports.default.fetch(new Request(
      `http://localhost:5173/sign-in?redirect=${encodeURIComponent(payload)}`,
      { headers: { host: "localhost:5173" } }
    ));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("</script><script>");
    expect(html).toContain("/sign-in");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  }, 20_000);

  it("keeps a safe same-origin redirect intact", async () => {
    const response = await exports.default.fetch(new Request(
      "http://localhost:5173/sign-in?redirect=%2Faccept-invitation%3FinvitationId%3Dabc",
      { headers: { host: "localhost:5173" } }
    ));
    const html = await response.text();
    expect(html).toContain("/accept-invitation?invitationId=abc");
  }, 20_000);

  it("never prints raw database messages in error summaries (R7)", () => {
    const leaked = Object.assign(new Error("password=hunter2 host=ep-secret.neon.tech"), {
      code: "28P01",
      name: "PostgresError"
    });

    const summary = safePostgresErrorSummary(leaked);
    expect(summary).toBe("PostgresError (28P01)");
    expect(summary).not.toContain("hunter2");
    expect(summary).not.toContain("ep-secret");

    expect(safeSettingsErrorSummary(leaked)).toBe("PostgresError (28P01)");
    expect(safeSettingsErrorSummary(new Error("token=abc123"))).toBe("Error");
  });
});
