import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * The D1 side of the step. test/setup.ts applies migrations/0001_auth.sql (the
 * same file `npm run db:migrate` sends to the deployed database) to a real
 * local D1 database, and these checks prove it creates what Better Auth needs.
 */
const EXPECTED_TABLES = [
  "account",
  "invitation",
  "jwks",
  "member",
  "oauthAccessToken",
  "oauthClient",
  "oauthClientAssertion",
  "oauthClientResource",
  "oauthConsent",
  "oauthRefreshToken",
  "oauthResource",
  "organization",
  "session",
  "user",
  "verification",
];

describe("D1 schema", () => {
  it("creates every table Better Auth needs", async () => {
    const { results } = await env.DB.prepare(
      "select name from sqlite_master where type = 'table' order by name",
    ).all<{ name: string }>();
    const tables = results.map((row) => row.name);

    for (const table of EXPECTED_TABLES) expect(tables).toContain(table);
  });

  it("keeps every user in a company with a role", async () => {
    const columns = await env.DB.prepare("pragma table_info(member)").all<{ name: string }>();
    const names = columns.results.map((row) => row.name);
    expect(names).toEqual(
      expect.arrayContaining(["organizationId", "userId", "role", "createdAt"]),
    );
  });
});
