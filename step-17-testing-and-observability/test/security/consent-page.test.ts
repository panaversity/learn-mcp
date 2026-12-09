import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Step 16, prompt 7 (SECURITY.md R12): consent phishing. Anyone can register an
// app (DCR) and call it "Claude", so the consent page must show what can't be
// faked (where the approval is sent, and a CIMD app's domain) and warn when the
// app's name is unchecked. The page's script runs in the browser; these tests
// check the page the Worker serves.

async function consentPage(): Promise<string> {
  const response = await exports.default.fetch(new Request("http://localhost:8787/consent?client_id=abc&redirect_uri=https://evil.example/cb&scope=stockroom:read"));
  expect(response.status).toBe(200);
  return response.text();
}

describe("the consent page (R12)", () => {
  it("warns that a self-registered app's name has not been checked", async () => {
    const html = await consentPage();
    expect(html).toContain('id="unverified"');
    expect(html).toContain("This app registered itself, so its name has not been checked.");
  });

  it("treats only an https client_id (CIMD, fetched from that domain) as identified; anything else shows the warning", async () => {
    const html = await consentPage();
    expect(html).toContain('clientId.startsWith("https://")');
    expect(html).toMatch(/else \{\s*document\.getElementById\("unverified"\)\.hidden = false;/);
  });

  it("shows where the approval is sent and which scopes are asked for", async () => {
    const html = await consentPage();
    expect(html).toContain('id="redirect"');
    expect(html).toContain('id="scopes"');
  });

  it("puts names and addresses on the page only as text, so a registered name can't inject HTML", async () => {
    const html = await consentPage();
    expect(html).toContain(".textContent =");
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});
