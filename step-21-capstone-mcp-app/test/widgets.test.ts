import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import stockTableSource from "../widgets/stock-table/main.tsx?raw";
import reorderFormSource from "../widgets/reorder-form/main.tsx?raw";
import poCardSource from "../widgets/po-card/main.tsx?raw";
import dashboardSource from "../widgets/inventory-dashboard/main.tsx?raw";
import reportSource from "../widgets/report/main.tsx?raw";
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
const widgetUris = [
  "ui://widgets/stock-table.html",
  "ui://widgets/reorder-form.html",
  "ui://widgets/po-card.html",
  "ui://widgets/inventory-dashboard.html",
  "ui://widgets/report.html",
  "ui://widgets/event-feed.html",
  "ui://widgets/plan.html"
] as const;
let token = "";

async function createToken(): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: userId, iss: issuer, aud: resource, azp: "step9-vitest-client", orgId, scope: "inventory:read inventory:write" } }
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
    .bind(userId, "Widget Tester", "widget-test@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Widget Test Company", "widget-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("widget-test-member", orgId, userId, "staff", now).run();
  token = await createToken();
});

describe("MCP Apps widgets", () => {
  it("lists every widget as a ui:// resource", async () => {
    const response = await call("resources/list");
    const uris = (response.result?.resources ?? []).map((entry) => entry.uri);
    for (const uri of widgetUris) expect(uris).toContain(uri);
  });

  it("serves self-contained MCP Apps HTML bundles", async () => {
    for (const uri of widgetUris) {
      const response = await call("resources/read", { uri });
      const content = response.result?.contents?.[0];
      expect(content?.uri).toBe(uri);
      expect(content?.mimeType).toBe("text/html;profile=mcp-app");
      expect(content?.text).toContain('id="root"');
      expect(content?.text).not.toMatch(/<script[^>]+src=/i);
      expect(content?.text).not.toMatch(/<link[^>]+href=/i);
    }
  });

  it("registers the tenant tools", async () => {
    const response = await call("tools/list");
    const names = (response.result?.tools ?? []).map((entry) => entry.name);
    for (const name of ["list_my_companies", "get_my_permissions", "get_company_settings", "update_company_settings", "invite_member", "remove_member"]) {
      expect(names).toContain(name);
    }
  });

  it("renders widget text through React, with no raw HTML sinks", () => {
    const sources: Record<string, string> = {
      stockTable: stockTableSource,
      reorderForm: reorderFormSource,
      poCard: poCardSource,
      dashboard: dashboardSource,
      report: reportSource,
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
