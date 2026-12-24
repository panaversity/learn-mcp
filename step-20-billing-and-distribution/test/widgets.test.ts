import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import tableSource from "../widgets/table/main.tsx?raw";
import chartSource from "../widgets/chart/main.tsx?raw";
import formSource from "../widgets/form/main.tsx?raw";
import reportSource from "../widgets/report/main.tsx?raw";
import kpiCardSource from "../widgets/kpi-card/main.tsx?raw";
import eventFeedSource from "../widgets/event-feed/main.tsx?raw";
import planSource from "../widgets/plan/main.tsx?raw";
import widgetAppSource from "../widgets/shared/app.ts?raw";
import widgetComponentsSource from "../widgets/shared/components.tsx?raw";

type McpResponse = {
  result?: {
    resources?: Array<{ uri?: string; name?: string; mimeType?: string }>;
    contents?: Array<{ uri?: string; mimeType?: string; text?: string }>;
    tools?: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
  };
  error?: { code?: number; message?: string };
};

const userId = "step9-widget-test-user";
const orgId = "step9-widget-test-company";
const widgetLinks = [
  { uri: "ui://widgets/table.html", tool: "list_orders" },
  { uri: "ui://widgets/table.html", tool: "search_sales_policy" },
  { uri: "ui://widgets/chart.html", tool: "get_sales_summary" },
  { uri: "ui://widgets/chart.html", tool: "answer_business_question" },
  { uri: "ui://widgets/form.html", tool: "order_form" },
  { uri: "ui://widgets/report.html", tool: "generate_sales_report" },
  { uri: "ui://widgets/report.html", tool: "get_report_status" },
  { uri: "ui://widgets/report.html", tool: "get_import_status" },
  { uri: "ui://widgets/kpi-card.html", tool: "get_sales_kpis" },
  { uri: "ui://widgets/event-feed.html", tool: "list_recent_events" },
  { uri: "ui://widgets/plan.html", tool: "get_my_plan" }
] as const;
let token = "";

async function createToken(): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: userId, iss: issuer, aud: resource, azp: "step9-vitest-client", orgId, scope: "sales:read sales:write" } }
  });
  return signed.token;
}

async function call(method: string, params: Record<string, unknown> = {}): Promise<McpResponse> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(userId, "Step 9 Widget Tester", "step9-widget-test@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Step 9 Widget Test Company", "step9-widget-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("step9-widget-test-member", orgId, userId, "member", now).run();
  token = await createToken();
});

describe("MCP Apps widgets", () => {
  it("lists every widget as a ui:// resource", async () => {
    const response = await call("resources/list");
    const uris = (response.result?.resources ?? []).map((entry) => entry.uri);
    for (const { uri } of widgetLinks) expect(uris).toContain(uri);
  });

  it("serves self-contained MCP Apps HTML bundles", async () => {
    for (const { uri } of widgetLinks) {
      const response = await call("resources/read", { uri });
      const content = response.result?.contents?.[0];
      expect(content?.uri).toBe(uri);
      expect(content?.mimeType).toBe("text/html;profile=mcp-app");
      expect(content?.text).toContain('id="root"');
      expect(content?.text).not.toMatch(/<script[^>]+src=/i);
      expect(content?.text).not.toMatch(/<link[^>]+href=/i);
    }
  });

  it("points each tool at its widget", async () => {
    const response = await call("tools/list");
    const tools = response.result?.tools ?? [];
    for (const { uri, tool } of widgetLinks) {
      expect(tools.find((entry) => entry.name === tool)?._meta?.ui?.resourceUri).toBe(uri);
    }
  });

  it("renders widget text through React, with no raw HTML sinks", () => {
    // React escapes text children, so the proof is that no widget bypasses
    // that with an HTML sink or an eval-like call.
    const sources: Record<string, string> = {
      table: tableSource,
      chart: chartSource,
      form: formSource,
      report: reportSource,
      kpiCard: kpiCardSource,
      eventFeed: eventFeedSource,
      plan: planSource,
      sharedApp: widgetAppSource,
      sharedComponents: widgetComponentsSource
    };
    for (const [name, source] of Object.entries(sources)) {
      expect(source, name).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    }
  });
});
