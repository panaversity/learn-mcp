import { describe, expect, it } from "vitest";
import { grantedScopes, toAuthInfo } from "../src/scopes";

describe("grantedScopes", () => {
  it("splits the scope claim into a set", () => {
    expect([...grantedScopes({ scope: "sales:read sales:write" })]).toEqual(["sales:read", "sales:write"]);
  });

  it("ignores repeated spaces, a missing claim and a non-string claim", () => {
    expect([...grantedScopes({ scope: "  sales:read   sales:read " })]).toEqual(["sales:read"]);
    expect(grantedScopes({})).toEqual(new Set());
    expect(grantedScopes({ scope: 42 })).toEqual(new Set());
  });
});

describe("toAuthInfo", () => {
  const resourceUrl = "https://server.example/mcp";
  const request = new Request(resourceUrl, { headers: { authorization: "Bearer test-token" } });

  it("builds AuthInfo from verified claims", () => {
    const info = toAuthInfo(request, { azp: "client-1", scope: "sales:read", exp: 1234 }, resourceUrl);
    expect(info.token).toBe("test-token");
    expect(info.clientId).toBe("client-1");
    expect(info.scopes).toEqual(["sales:read"]);
    expect(info.expiresAt).toBe(1234);
    expect(info.resource.href).toBe(resourceUrl);
  });

  it("falls back to client_id and then unknown, and omits a missing expiry", () => {
    expect(toAuthInfo(request, { client_id: "client-2" }, resourceUrl).clientId).toBe("client-2");
    expect(toAuthInfo(request, {}, resourceUrl).clientId).toBe("unknown");
    expect(toAuthInfo(request, {}, resourceUrl).expiresAt).toBeUndefined();
  });

  it("reads the bearer token case-insensitively and tolerates its absence", () => {
    const lower = new Request(resourceUrl, { headers: { authorization: "bearer abc" } });
    expect(toAuthInfo(lower, {}, resourceUrl).token).toBe("abc");
    expect(toAuthInfo(new Request(resourceUrl), {}, resourceUrl).token).toBe("");
  });
});
