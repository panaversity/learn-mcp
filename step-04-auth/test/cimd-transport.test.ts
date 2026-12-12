import { describe, expect, it } from "vitest";
import { isAllowedCimdDocumentUrl } from "../src/cimd-transport";

describe("CIMD metadata URL policy", () => {
  it("allows Claude's current CIMD metadata URL", () => {
    expect(
      isAllowedCimdDocumentUrl("https://claude.ai/oauth/mcp-oauth-client-metadata")
    ).toBe(true);
  });

  it("allows ChatGPT's stable and callback-specific CIMD URLs", () => {
    expect(isAllowedCimdDocumentUrl("https://chatgpt.com/oauth/client.json")).toBe(true);
    expect(
      isAllowedCimdDocumentUrl("https://chatgpt.com/oauth/callback_123/client.json")
    ).toBe(true);
  });

  it("rejects non-HTTPS and untrusted metadata URLs", () => {
    expect(isAllowedCimdDocumentUrl("http://claude.ai/oauth/mcp-oauth-client-metadata")).toBe(false);
    expect(isAllowedCimdDocumentUrl("https://claude.ai.attacker.example/oauth/mcp-oauth-client-metadata")).toBe(false);
    expect(isAllowedCimdDocumentUrl("https://attacker.example/oauth/client.json")).toBe(false);
  });
});
