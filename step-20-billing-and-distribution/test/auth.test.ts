import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * Step 04 changes the first thing a client sees: /mcp refuses to do anything
 * without a token, and tells the client where to sign in.
 */

const postMcp = () =>
  exports.default.fetch(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );

describe("authorization", () => {
  it("refuses /mcp without a token", async () => {
    const response = await postMcp();
    expect(response.status).toBe(401);

    const challenge = response.headers.get("www-authenticate") ?? "";
    // RFC 9728: the client is told which metadata document describes us.
    expect(challenge.toLowerCase()).toContain("bearer");
    expect(challenge).toContain("resource_metadata=");
  });

  it("publishes the protected resource metadata the challenge points to", async () => {
    const response = await postMcp();
    const challenge = response.headers.get("www-authenticate") ?? "";
    const metadataUrl = /resource_metadata="?([^",\s]+)"?/.exec(challenge)?.[1];
    expect(metadataUrl).toBeTruthy();

    const metadata = await exports.default.fetch(new Request(metadataUrl!));
    expect(metadata.status).toBe(200);

    const body = (await metadata.json()) as {
      resource?: string;
      authorization_servers?: string[];
    };
    // Tokens are audience-bound to exactly this resource (mcp({ resource })).
    expect(body.resource).toBe("http://localhost:8787/mcp");
    expect(body.authorization_servers?.length).toBeGreaterThan(0);
  });

  it("serves the authorization server metadata clients discover after a 401", async () => {
    const response = await exports.default.fetch(
      new Request("http://localhost:8787/.well-known/oauth-authorization-server/api/auth"),
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      issuer?: string;
      authorization_endpoint?: string;
      token_endpoint?: string;
    };
    expect(body.issuer).toBe("http://localhost:8787/api/auth");
    expect(body.authorization_endpoint).toContain("/oauth2/authorize");
    expect(body.token_endpoint).toContain("/oauth2/token");
  });

  it("serves the sign-in page the OAuth flow redirects to", async () => {
    const response = await exports.default.fetch(new Request("http://localhost:8787/sign-in"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Stockroom sales assistant");
  });
});
