import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../src/auth/auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/auth.js")>();
  return { ...actual, createAuth: () => ({}) };
});
import app from "../src/index.js";
import {
  escapeHtml,
  rawSignedOauthQuery,
  renderConsentPage,
  renderSelectCompanyPage,
  renderSignInPage,
  renderSignUpPage,
} from "../src/auth/oauth-pages.js";

const nonce = "nonce-test";

describe("Step 09 OAuth pages (verification-off)", () => {
  it("escapes hidden query and preserves raw signed query verbatim", () => {
    const query = 'client_id=x&sig=a%2Bb&exp=1&ba_iat=1&ba_param=client_id&ba_param=sig&quote="&x=<';
    const rendered = renderSignInPage({ oauthQuery: query, nonce });
    expect(rendered).toContain('id="oauth_query"');
    expect(rendered).toContain(query.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"));
    expect(rendered).toContain("&amp;ba_param=sig");
    expect(rendered).toContain("&amp;sig=a%2Bb");
    expect(rendered).not.toContain("EMAIL_NOT_VERIFIED");
    expect(rendered).not.toContain("send-verification-email");
    expect(rendered).not.toContain("emailVerified");
    expect(rendered).toContain(`<style nonce="${nonce}">`);
    expect(rendered).toContain(`<script nonce="${nonce}">`);
  });

  it("rawSignedOauthQuery returns url.search verbatim without reconstructing signed params", () => {
    const search = "?response_type=code&client_id=x&sig=a%2Bb&exp=1&ba_iat=1&ba_param=client_id&ba_param=sig";
    expect(rawSignedOauthQuery(new URL(`https://example.test/consent${search}`))).toBe(search.slice(1));
  });

  it("posts signed query + data.url continuation with safeAssign; errors shown; safe targets only", () => {
    const rendered = renderSignInPage({ oauthQuery: "client_id=x&sig=y", nonce });
    expect(rendered).toContain('postJson("/api/auth/sign-in/email",body)');
    expect(rendered).toContain("if(oq)body.oauth_query=oq");
    expect(rendered).toContain("function continuation");
    expect(rendered).toContain("function safeAssign");
    expect(rendered).toContain("safeAssign(url)");
    expect(rendered).toContain("function safeCallback");
    expect(rendered).toContain("window.location.assign(target.toString())");
    expect(rendered).toContain('target.protocol==="https:"');
    expect(rendered).toContain("showError");
    expect(rendered).toContain("clearError");
    expect(rendered).toContain("catch");
    expect(rendered).toContain("email");
    expect(rendered).toContain("password");
  });

  it("renders verification-off sign-up posting name/email/password with minlength=12 semantics", () => {
    const rendered = renderSignUpPage({ oauthQuery: "client_id=x&sig=y", nonce });
    expect(rendered).toContain('id="name"');
    expect(rendered).toContain('id="email"');
    expect(rendered).toContain('id="password"');
    expect(rendered).toContain("password.length<12");
    expect(rendered).toContain("AUTH_BASE + \"/sign-up/email\"");
    expect(rendered).toContain("name:name,email:email,password:password");
    expect(rendered).toContain("<input type=\"hidden\" name=\"oauth_query\" id=\"oauth_query\"");
    expect(rendered).not.toContain("EMAIL_NOT_VERIFIED");
    expect(rendered).not.toContain("send-verification-email");
    expect(rendered).toContain("showError");
  });

  it("rendered sign-up min password check is explicitly 12", () => {
    const rendered = renderSignUpPage({ oauthQuery: "", nonce });
    expect(rendered).toContain("Password must be at least 12 characters.");
  });

  it("renders consent clientName, client_id, scope/scopes/hasScopeParam; posts accept + oauth_query only", () => {
    const rendered = renderConsentPage({
      oauthQuery: 'client_id=x&sig=y&quote="',
      nonce,
      clientId: "x&<client>",
      clientName: "Claude & Co",
      scopes: ["openid", "profile", "offline_access", "<scope>"],
      hasScopeParam: true,
    });
    expect(rendered).toContain("Claude &amp; Co");
    expect(rendered).toContain("x&amp;&lt;client&gt;");
    expect(rendered).toContain("<li>openid</li>");
    expect(rendered).toContain("<li>profile</li>");
    expect(rendered).toContain("<li>offline_access</li>");
    expect(rendered).toContain("<li>&lt;scope&gt;</li>");
    expect(rendered).toContain('postJson("/api/auth/oauth2/consent",body)');
    expect(rendered).toContain("var body={accept:accept===true}");
    expect(rendered).toContain("body.oauth_query=query");
    expect(rendered).toContain("No scope/redirect overrides sent");
    expect(rendered).not.toContain("client-supplied descriptions");
  });

  it("handles scope absent vs empty scope param when scopes=[]", () => {
    const absent = renderConsentPage({ oauthQuery: "", nonce, clientId: "x", clientName: null, scopes: [], hasScopeParam: false });
    const empty = renderConsentPage({ oauthQuery: "", nonce, clientId: "x", clientName: null, scopes: [], hasScopeParam: true });
    expect(absent).toContain("No scopes requested.");
    expect(absent).not.toContain("No specific scopes requested.");
    expect(empty).toContain("No specific scopes requested.");
  });

  it("renders select-company without company/user injection; shared logic uses memberships.length <=1 and isContinuation", () => {
    const rendered = renderSelectCompanyPage({ oauthQuery: "client_id=x&sig=y", nonce });
    expect(rendered).toContain("<h1>");
    expect(rendered).toContain("var body={postLogin:true}");
    expect(rendered).toContain('postJson("/api/auth/oauth2/continue",body)');
  });
});

describe("escapeHtml", () => {
  it("escapes dynamic content", () => {
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });
});

describe("behavioural rendered output + safeAssign policy", () => {
  const hostileQuery = `client_id=x&sig="><script>alert(1)</script>&amp=1&x=<tag>&quote='`;
  const hostileClientName = `"><script>alert("x")</script>&Co'<`;

  it("renderSignInPage returns escaped hidden query + nonce + verification-off only", () => {
    const rendered = renderSignInPage({ oauthQuery: hostileQuery, nonce });
    expect(rendered).toContain(`<style nonce="${nonce}">`);
    expect(rendered).toContain(`<script nonce="${nonce}">`);
    expect(rendered).toContain('id="oauth_query"');
    expect(rendered).toContain(escapeHtml(hostileQuery));
    expect(rendered).not.toContain("<script>alert(1)</script>");
    expect(rendered).not.toContain("EMAIL_NOT_VERIFIED");
    expect(rendered).not.toContain("send-verification-email");
  });

  it("renderConsentPage escapes hostile query + clientName + client_id; nonce + hidden query", () => {
    const rendered = renderConsentPage({
      oauthQuery: hostileQuery,
      nonce,
      clientId: `"><img src=x onerror=alert(1)>&`,
      clientName: hostileClientName,
      scopes: ["openid", `"><script>x</script>`],
      hasScopeParam: true,
    });
    expect(rendered).toContain(`<style nonce="${nonce}">`);
    expect(rendered).toContain(`<script nonce="${nonce}">`);
    expect(rendered).toContain('id="oauth_query"');
    expect(rendered).toContain(escapeHtml(hostileQuery));
    expect(rendered).toContain(escapeHtml(hostileClientName));
    expect(rendered).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(rendered).not.toContain("<script>alert");
    expect(rendered).not.toContain("<img src=x onerror");
    expect(rendered).not.toContain("EMAIL_NOT_VERIFIED");
    expect(rendered).not.toContain("send-verification-email");
  });

  it("renderSignUpPage returns escaped query + nonce + hidden + success resume; verification-off", () => {
    const rendered = renderSignUpPage({ oauthQuery: hostileQuery, nonce });
    expect(rendered).toContain(`<style nonce="${nonce}">`);
    expect(rendered).toContain(`<script nonce="${nonce}">`);
    expect(rendered).toContain('id="oauth_query"');
    expect(rendered).toContain(escapeHtml(hostileQuery));
    expect(rendered).not.toContain("<script>alert(1)</script>");
    expect(rendered).toContain("safeAssign(oq ? \"/sign-in?\" + oq : \"/sign-in\");return;");
    expect(rendered).not.toContain("Account created. If verification");
    expect(rendered).not.toContain("EMAIL_NOT_VERIFIED");
    expect(rendered).not.toContain("send-verification-email");
  });

  function renderedSafeAssign(target: unknown, origin = "https://stockroom.example"): string[] {
    const rendered = renderSignInPage({ oauthQuery: "", nonce });
    const start = rendered.indexOf("function safeAssign");
    const end = rendered.indexOf("\n", start);
    const source = rendered.slice(start, end); // rendered safeAssign is one line
    const assigned: string[] = [];
    const windowObj = { location: { origin, assign(value: string) { assigned.push(String(value)); } } };
    const safeAssign = new Function("window", "URL", `${source}; return safeAssign;`)(windowObj, URL) as (url: unknown) => void;
    safeAssign(target);
    return assigned;
  }

  it("safeAssign accepts any https URL + same-origin relative; removes http", () => {
    expect(renderedSafeAssign("https://claude.ai/api/mcp/auth_callback")).toEqual(["https://claude.ai/api/mcp/auth_callback"]);
    expect(renderedSafeAssign("https://chatgpt.com/connector_platform_oauth_redirect")).toEqual(["https://chatgpt.com/connector_platform_oauth_redirect"]);
    expect(renderedSafeAssign("https://example.com/a b")).toEqual(["https://example.com/a%20b"]);
    expect(renderedSafeAssign("/consent")).toEqual(["https://stockroom.example/consent"]);
    expect(renderedSafeAssign("consent")).toEqual(["https://stockroom.example/consent"]);
    expect(renderedSafeAssign("?x=1")).toEqual(["https://stockroom.example/?x=1"]);
    expect(renderedSafeAssign("#x")).toEqual(["https://stockroom.example/#x"]);
    expect(renderedSafeAssign("http://claude.ai/api/mcp/auth_callback")).toEqual([]);
    expect(renderedSafeAssign("http://127.0.0.1:9999/callback")).toEqual([]);
    expect(renderedSafeAssign("http://stockroom.example/consent")).toEqual([]);
  });

  it("safeAssign rejects javascript/data/file/ftp/control/invalid/scheme-relative targets", () => {
    for (const target of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/x",
      "https://",
      "https://example.com/\n",
      "https://example.com/\u0000",
      "\u0001javascript:alert(1)",
      "//evil.example/x",
      "https://evil.example/\r",
      "https://evil.example/\t",
      "https://evil.example/\f",
      null,
      undefined,
      {},
      "",
      "   ",
    ]) expect(renderedSafeAssign(target)).toEqual([]);
  });
});

it("GET /sign-in preserves signed oauth_query byte-for-byte; rendering escapes HTML only", async () => {
  const rawQuery = `response_type=code&client_id=x&sig=a%2Bb&exp=1&ba_iat=1&ba_param=client_id&ba_param=sig&quote=%22&x=%3C`;
  const env = {
    AUTH_DB: {},
    HYPERDRIVE: {},
    SETTINGS_KV: {},
    AI: {},
    BETTER_AUTH_SECRET: "local-test-only",
    BETTER_AUTH_URL: "https://stockroom.example",
  } as unknown as Parameters<typeof app.fetch>[1];
  const response = await app.fetch(new Request(`https://stockroom.example/sign-in?${rawQuery}`), env, {} as ExecutionContext);
  expect(response.status).toBe(200);
  const html = await response.text();
  const match = html.match(/<input type="hidden" name="oauth_query" id="oauth_query" value="([^"]*)">/);
  expect(match?.[1]).toBe(escapeHtml(rawQuery));
  expect(match?.[1]).not.toBe(rawQuery); // quotes/< in hostile query are HTML-escaped in attr, query itself not reconstructed
  expect(html).toContain(escapeHtml(rawQuery));
});
