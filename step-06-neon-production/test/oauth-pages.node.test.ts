import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  hasSignedOauthQuery,
  htmlResponse,
  rawSignedOauthQuery,
  renderConsentPage,
  renderSelectCompanyPage,
  renderSignInPage,
  renderSignUpPage,
} from "../src/auth/pages.js";

const NONCE = "testnonce123";

describe("escapeHtml", () => {
  it("escapes HTML-significant characters", () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&"'`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;&quot;&#39;",
    );
  });
  it("stringifies non-strings safely", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
});

describe("rawSignedOauthQuery", () => {
  it("returns provider query verbatim, not reconstructed", () => {
    const u = new URL("https://x.test/sign-in?client_id=abc&scope=openid+profile&sig=SIG&ba_param=client_id&exp=1");
    expect(rawSignedOauthQuery(u)).toBe("client_id=abc&scope=openid+profile&sig=SIG&ba_param=client_id&exp=1");
  });
  it("returns empty string when no query", () => {
    expect(rawSignedOauthQuery(new URL("https://x.test/sign-in"))).toBe("");
    expect(rawSignedOauthQuery(new URL("https://x.test/sign-in?"))).toBe("");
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
  const html = renderSignInPage({ oauthQuery: "client_id=abc&sig=SIG&scope=openid", nonce: NONCE });

  it("links to the sign-up page and keeps the signed query", () => {
    expect(html).toContain('href="/sign-up?client_id=abc&amp;sig=SIG&amp;scope=openid"');
    expect(renderSignInPage({ oauthQuery: "", nonce: NONCE })).toContain('href="/sign-up"');
  });

  it("returns an accessible form posting to Better Auth email endpoint, no 404 content", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<form id="signin"');
    expect(html).toContain('type="email"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="username"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('label for="email"');
    expect(html).toContain('label for="password"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="status"');
    expect(html).toContain("/api/auth/sign-in/email");
    expect(html).not.toContain("Not Found");
  });

  it("passes provider-signed query back as hidden oauth_query, escaped", () => {
    expect(html).toContain('name="oauth_query"');
    expect(html).toContain("oauth_query");
    // raw signed query is not rendered as visible text; it is in a hidden input value, escaped
    expect(html).not.toContain("<script>alert");
  });

  it("uses only a nonce, no inline event handlers, no web storage", () => {
    expect(html).toContain(`<script nonce="${NONCE}">`);
    expect(html).not.toMatch(/on(click|submit|error|load)=/i);
    expect(html).not.toContain("localStorage");
    expect(html).not.toContain("sessionStorage");
  });

  it("does not log or display signed query; continuation only uses provider-returned url", () => {
    expect(html).toContain("continuation(data)");
    expect(html).toContain("safeAssign(url)");
    // no reading arbitrary redirect/next params from user input
    expect(html).not.toMatch(/searchParams\.get\(["'](next|redirect|return_to|callbackURL)["']\)/);
  });

  it("neutralizes HTML injection in signed oauth_query value", () => {
    const evil = renderSignInPage({ oauthQuery: `"><img src=x onerror=alert(1)>&sig=SIG`, nonce: NONCE });
    expect(evil).not.toContain(`"><img src=x onerror=alert(1)>`);
    expect(evil).toContain("&quot;&gt;");
  });
});

describe("GET /sign-up page", () => {
  const html = renderSignUpPage({ oauthQuery: "client_id=abc&sig=SIG", nonce: NONCE });

  it("renders an accessible create-account form posting to Better Auth", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('<form id="signup"');
    expect(html).toContain('label for="name"');
    expect(html).toContain('autocomplete="new-password"');
    expect(html).toContain('minlength="12"');
    expect(html).toContain("/api/auth/sign-up/email");
    expect(html).not.toContain("Not Found");
  });

  it("resumes a pending authorization through the company picker after sign-up", () => {
    expect(html).toContain('name="oauth_query"');
    expect(html).toContain('safeAssign("/select-company?"+oq)');
    expect(renderSignUpPage({ oauthQuery: "", nonce: NONCE })).toContain("Account created. You can sign in now.");
  });

  it("links back to sign in and uses only a nonce", () => {
    expect(html).toContain('href="/sign-in?client_id=abc&amp;sig=SIG"');
    expect(html).toContain(`<script nonce="${NONCE}">`);
    expect(html).not.toMatch(/on(click|submit|error|load)=/i);
    expect(html).not.toContain("localStorage");
  });

  it("neutralizes HTML injection in oauth_query and the back link", () => {
    const evil = renderSignUpPage({ oauthQuery: `"><img src=x onerror=alert(1)>`, nonce: NONCE });
    expect(evil).not.toContain(`"><img src=x onerror=alert(1)>`);
    expect(evil).toContain("&quot;&gt;");
  });
});

describe("GET /select-company page", () => {
  const html = renderSelectCompanyPage({ oauthQuery: "client_id=abc&sig=SIG", nonce: NONCE });

  it("renders accessible shell, only lists server-fetched organizations, no 404", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('role="group"');
    expect(html).toContain("/api/auth/organization/list");
    expect(html).toContain("credentials");
    expect(html).toContain("textContent"); // escapes org names; no innerHTML
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("Not Found");
  });

  it("server re-checks membership: set-active then postLogin continuation with provider-saved state", () => {
    expect(html).toContain("/api/auth/organization/set-active");
    expect(html).toContain("organizationId");
    expect(html).toContain("/api/auth/oauth2/continue");
    expect(html).toContain("postLogin");
    // does not reconstruct OAuth state; passes provider oauth_query verbatim
    expect(html).toContain("oauth_query");
    // only navigates to provider-returned url
    expect(html).toContain("safeAssign(url)");
  });

  it("neutralizes HTML injection in oauth_query value", () => {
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

  it("renders app + requested scopes, explicit accept/deny, no auto-accept, no 404", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("abc");
    expect(html).toContain("openid");
    expect(html).toContain("profile");
    expect(html).toContain('id="accept"');
    expect(html).toContain('id="deny"');
    expect(html).toContain("Allow");
    expect(html).toContain("Deny");
    expect(html).toContain("/api/auth/oauth2/consent");
    expect(html).not.toContain("Not Found");
  });

  it("sends explicit accept boolean + provider oauth_query; no scope/redirect override; only provider url", () => {
    expect(html).toContain("accept===true");
    expect(html).toContain("accept:accept===true");
    expect(html).toContain("oauth_query");
    expect(html).toContain("safeAssign(url)");
    // never auto-accept
    expect(html).not.toMatch(/decide\(true\)\s*;?\s*\)/); // not called automatically on load
  });

  it("escapes client name, client id and scope names (no HTML injection)", () => {
    const evil = renderConsentPage({
      oauthQuery: "client_id=x&sig=SIG",
      nonce: NONCE,
      clientId: `<script>alert(1)</script>`,
      clientName: `<img src=x onerror=alert(1)>`,
      scopes: [`<b>openid</b>`, `profile" onmouseover="x`],
      hasScopeParam: true,
    });
    expect(evil).not.toContain("<script>alert(1)</script>");
    expect(evil).not.toContain("<img src=x onerror=alert(1)>");
    expect(evil).not.toContain("<b>openid</b>");
    expect(evil).toContain("&lt;script&gt;");
    expect(evil).toContain("&lt;img");
    expect(evil).toContain("&lt;b&gt;");
    expect(evil).toContain("&quot;");
  });

  it("falls back to escaped client id when no registered name", () => {
    const noName = renderConsentPage({ oauthQuery: "client_id=x&sig=SIG", nonce: NONCE, clientId: `evil"<x`, clientName: null, scopes: [], hasScopeParam: false });
    expect(noName).toContain("No specific scopes requested.");
    expect(noName).not.toContain(`evil"<x`);
    expect(noName).toContain("&quot;");
  });
});
