// Browser OAuth pages: pure rendering tests (no DB, no network).
// Ported into Step 08 with the pages, so the sign-in/consent front end cannot silently disappear again.
import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  hasSignedOauthQuery,
  htmlResponse,
  rawSignedOauthQuery,
  renderConsentPage,
  renderSelectCompanyPage,
  renderSignUpPage,
} from "../src/auth/oauth-pages.js";
import { renderSignInPage } from "../src/auth/sign-in-page.js";

const NONCE = "testnonce123";

describe("escapeHtml", () => {
  it("escapes HTML-significant characters", () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&"'`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;&quot;&#39;",
    );
  });
});

describe("rawSignedOauthQuery", () => {
  it("returns provider query verbatim, not reconstructed", () => {
    const u = new URL("https://x.test/sign-in?client_id=abc&scope=openid+profile&sig=SIG&ba_param=client_id&exp=1");
    expect(rawSignedOauthQuery(u)).toBe("client_id=abc&scope=openid+profile&sig=SIG&ba_param=client_id&exp=1");
  });
  it("returns empty string when no query", () => {
    expect(rawSignedOauthQuery(new URL("https://x.test/sign-in"))).toBe("");
  });
  it("detects signed query via sig param", () => {
    expect(hasSignedOauthQuery(new URL("https://x.test/consent?sig=SIG"))).toBe(true);
    expect(hasSignedOauthQuery(new URL("https://x.test/consent"))).toBe(false);
  });
});

describe("security headers + CSP", () => {
  it("serves HTML with no-store, nosniff, no-referrer, frame denial and restrictive CSP (no unsafe-inline)", () => {
    const res = htmlResponse("<p>ok</p>", NONCE);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'nonce-${NONCE}'`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });
});

describe("GET /sign-in page", () => {
  const html = renderSignInPage("client_id=abc&sig=SIG&scope=openid");

  it("renders an accessible form posting to Better Auth, no 404 content", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<form id="signin"');
    expect(html).toContain('type="email"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain("/api/auth/sign-in/email");
    expect(html).not.toContain("Not Found");
  });

  it("passes the provider-signed query back as an escaped hidden oauth_query", () => {
    expect(html).toContain('name="oauth_query"');
    const evil = renderSignInPage(`"><img src=x onerror=alert(1)>&sig=SIG`);
    expect(evil).not.toContain(`"><img src=x onerror=alert(1)>`);
    expect(evil).toContain("&quot;&gt;");
  });

  it("continues only to the provider-returned url; no web storage", () => {
    expect(html).toContain("safeAssign");
    expect(html).toContain("continuation(data)");
    expect(html).not.toContain("localStorage");
    expect(html).not.toContain("sessionStorage");
  });
});

describe("GET /sign-up page", () => {
  const html = renderSignUpPage({ oauthQuery: "client_id=abc&sig=SIG", nonce: NONCE });

  it("renders an accessible create-account form posting to Better Auth", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<form id="signup"');
    expect(html).toContain('autocomplete="new-password"');
    expect(html).toContain('minlength="12"');
    expect(html).toContain('postJson("/api/auth/sign-up/email"');
    expect(html).not.toMatch(/postJson\(AUTH_BASE/);
    expect(html).not.toContain("Not Found");
  });

  it("uses only a nonce and links back to sign in", () => {
    expect(html).toContain(`<script nonce="${NONCE}">`);
    expect(html).not.toMatch(/on(click|submit|error|load)=/i);
    expect(html).not.toContain("localStorage");
    expect(html).toContain('href="/sign-in"');
  });

  it("neutralizes HTML injection in oauth_query", () => {
    const evil = renderSignUpPage({ oauthQuery: `"><img src=x onerror=alert(1)>`, nonce: NONCE });
    expect(evil).not.toContain(`"><img src=x onerror=alert(1)>`);
    expect(evil).toContain("&quot;&gt;");
  });
});

describe("GET /select-company page", () => {
  const html = renderSelectCompanyPage({ oauthQuery: "client_id=abc&sig=SIG", nonce: NONCE });

  it("lists only server-fetched organizations and continues through set-active", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("/api/auth/organization/list");
    expect(html).toContain("/api/auth/organization/set-active");
    expect(html).toContain("postLogin");
    expect(html).toContain("oauth_query");
    expect(html).toContain("safeAssign");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("Not Found");
  });

  it("neutralizes HTML injection in oauth_query", () => {
    const evil = renderSelectCompanyPage({ oauthQuery: `<script>alert(1)</script>&sig=SIG`, nonce: NONCE });
    expect(evil).not.toContain("<script>alert(1)</script>");
    expect(evil).toContain("&lt;script&gt;");
  });
});

describe("GET /consent page", () => {
  const html = renderConsentPage({
    oauthQuery: "client_id=abc&scope=openid+profile&sig=SIG",
    nonce: NONCE,
    clientId: "abc",
    clientName: "ChatGPT",
    scopes: ["openid", "profile"],
    hasScopeParam: true,
  });

  it("renders app + requested scopes, explicit accept/deny, no auto-accept", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("openid");
    expect(html).toContain("Allow");
    expect(html).toContain("Deny");
    expect(html).toContain("/api/auth/oauth2/consent");
    expect(html).not.toContain("Not Found");
  });

  it("escapes client name, client id and scope names", () => {
    const evil = renderConsentPage({
      oauthQuery: "client_id=x&sig=SIG",
      nonce: NONCE,
      clientId: `<script>alert(1)</script>`,
      clientName: `<img src=x onerror=alert(1)>`,
      scopes: [`<b>openid</b>`],
      hasScopeParam: true,
    });
    expect(evil).not.toContain("<script>alert(1)</script>");
    expect(evil).not.toContain("<img src=x onerror=alert(1)>");
    expect(evil).not.toContain("<b>openid</b>");
    expect(evil).toContain("&lt;script&gt;");
  });

  it("says so when no scopes were requested", () => {
    const noScopes = renderConsentPage({ oauthQuery: "client_id=x&sig=SIG", nonce: NONCE, clientId: "x", clientName: null, scopes: [], hasScopeParam: false });
    expect(noScopes).toContain("No specific scopes requested.");
  });
});
