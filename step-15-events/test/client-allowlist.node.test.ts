import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAllowedClientMetadata } from "../src/auth/client-allowlist.js";

const metadataUrl = "https://claude.ai/oauth/client.json";
const redirectStatuses = [301, 302, 303, 307, 308] as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CIMD Node fallback (no @cloudflare/vitest-plugin)", () => {
  it.each(redirectStatuses)("rejects redirect status %i without following it", async (status) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(null, { status, headers: { location: "https://evil.example/metadata.json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchAllowedClientMetadata(metadataUrl, { headers: { "if-none-match": '"v1"' } }))
      .rejects.toThrow("client metadata redirects are not followed");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(metadataUrl, expect.objectContaining({ redirect: "manual" }));
  });

  it("accepts 304 Not Modified and preserves conditional request headers", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchAllowedClientMetadata(metadataUrl, { headers: { "if-none-match": '"v1"' } });

    expect(response.status).toBe(304);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Headers).get("if-none-match")).toBe('"v1"');
    expect(init.redirect).toBe("manual");
  });

  it("keeps URL validation intact", async () => {
    await expect(fetchAllowedClientMetadata("https://evil.example/oauth/client.json")).rejects.toThrow("client metadata URL not allowed");
    await expect(fetchAllowedClientMetadata("https://claude.ai/not-oauth/client.json")).rejects.toThrow("client metadata URL not allowed");
  });
});
