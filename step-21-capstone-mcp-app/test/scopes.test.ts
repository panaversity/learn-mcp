import { INVENTORY_READ, INVENTORY_WRITE, grantedScopes, toAuthInfo } from "../src/scopes";
import { describe, expect, it } from "vitest";

describe("OAuth scopes", () => {
  it("advertises inventory scopes", () => {
    expect(INVENTORY_READ).toBe("inventory:read");
    expect(INVENTORY_WRITE).toBe("inventory:write");
  });

  it("reads the granted scopes from the token", () => {
    expect([...grantedScopes({ scope: "inventory:read inventory:write" })]).toEqual(["inventory:read", "inventory:write"]);
    expect([...grantedScopes({ scope: "  inventory:read   inventory:read " })]).toEqual(["inventory:read"]);
    expect([...grantedScopes({})]).toEqual([]);
  });

  it("builds SDK AuthInfo with the granted scopes", () => {
    const request = new Request("https://example.test/mcp", {
      headers: { authorization: "Bearer abc" }
    });
    const info = toAuthInfo(request, { azp: "client-1", scope: "inventory:read", exp: 1234 }, "https://example.test/mcp");
    expect(info.token).toBe("abc");
    expect(info.clientId).toBe("client-1");
    expect(info.scopes).toEqual(["inventory:read"]);
    expect(info.expiresAt).toBe(1234);
  });
});
