import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../../src/auth/client-metadata-fetch";

// The CIMD fetch (SECURITY.md R11, R12): Better Auth downloads an app's client
// details from its client_id URL. A redirect is refused, but 304 Not Modified is
// not a redirect: Better Auth re-asks with If-None-Match, and chatgpt.com answers
// 304. Refusing it broke ChatGPT's sign-in on 4 December 2026.

const CHATGPT = "https://chatgpt.com/oauth/client.json";

afterEach(() => vi.restoreAllMocks());

describe("fetching a client metadata document (CIMD)", () => {
  it("passes a 304 Not Modified back to Better Auth instead of treating it as a redirect", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304, headers: { etag: 'W/"abc"' } }));
    const response = await fetchClientMetadataResource(CHATGPT, { headers: { "If-None-Match": 'W/"abc"' } });
    expect(response.status).toBe(304);
  });

  it("refuses a real redirect, and never follows it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://evil.example/client.json?x=1" } }));
    await expect(fetchClientMetadataResource(CHATGPT, {})).rejects.toThrow(/must not redirect \(HTTP 302 to https:\/\/evil\.example\/client\.json\)/);
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("returns a 200 document as it came", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ client_id: CHATGPT }));
    const response = await fetchClientMetadataResource(CHATGPT, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ client_id: CHATGPT });
  });

  it("refuses local names and IP addresses before fetching anything", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(fetchClientMetadataResource("https://localhost/client.json", {})).rejects.toThrow(/public hostname/);
    await expect(fetchClientMetadataResource("https://169.254.169.254/client.json", {})).rejects.toThrow(/public hostname/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
