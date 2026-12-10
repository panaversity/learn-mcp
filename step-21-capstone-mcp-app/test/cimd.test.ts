import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAllowedClientMetadata } from "../src/auth/client-allowlist.js";

const URL = "https://claude.ai/oauth/client.json";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("CIMD conditional requests", () => {
  it.each([301, 302, 303, 307, 308])("rejects redirect status %i without following it", async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status, headers: { location: "https://evil.example/x" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchAllowedClientMetadata(URL, { headers: { "if-none-match": "\"v1\"" } })).rejects.toThrow("client metadata redirects are not followed");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(URL, expect.objectContaining({ redirect: "manual" }));
  });

  it("handles 304 Not Modified without treating it as a redirect", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 304, headers: { etag: "\"v1\"" } }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await fetchAllowedClientMetadata(URL, { headers: { "if-none-match": "\"v1\"" } });
    expect(response.status).toBe(304);
    expect(fetchMock).toHaveBeenCalledWith(URL, expect.objectContaining({
      redirect: "manual",
      headers: expect.any(Headers),
    }));
    const passedInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((passedInit.headers as Headers).get("if-none-match")).toBe("\"v1\"");
  });
});
