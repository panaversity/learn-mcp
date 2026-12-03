import { env, tracing } from "cloudflare:workers";
import { McpServer, inputRequired } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import formHtml from "./generated/widgets/form";
import tableHtml from "./generated/widgets/table";
import kpiCardHtml from "./generated/widgets/kpi-card";
import reportHtml from "./generated/widgets/report";
import { getAuth, getMcpResource } from "./auth";
import { readCompanySettings, writeCompanySettings } from "./company";
import { forTenant, withSharedClient } from "./db";
import { getTenantContext, tenantStorage } from "./identity";
import { consentPage, loginPage } from "./pages";
import { resolveTier, tenantKey, type TenantContext } from "./tenant";
import {
  IMPORT_BATCH_SIZE,
  ImportValidationError,
  type ImportBatchMessage,
  type ImportCsvRow,
  getImportStatus,
  importBelongsToOrg,
  parseImportCsv,
  recordImport,
  recordRowResult,
  rowAlreadyProcessed,
} from "./imports";
import { listProducts, applyStockCount, getDashboardOverview, ProductNotFoundError } from "./stock";
import { listSuppliers } from "./suppliers";
import {
  PurchaseOrderValidationError,
  PurchaseOrderNotFoundError,
  createPurchaseOrder,
  listPurchaseOrders,
  approvePurchaseOrder,
} from "./purchase-orders";
import { enforceRateLimit, getUserStateStub } from "./user-state";
import { clientSupportsElicitation, requireConfirmation, verifyConfirmRequestState } from "./confirm";
import { extractToolCall, logToolCall, toolCallContext } from "./logging";
import { PLAN_LIMITS, PLANS, PLAN_PRICE_USD, checkPlanAndUsage, readBillingInfo, type Plan } from "./billing";
import { getCompanyUsageStub } from "./company-usage";
import { createUpgradeCheckoutUrl, handleStripeWebhook } from "./stripe";
import { billingSuccessPage, billingCancelPage } from "./pages";
import { getEmbedder } from "./embed";
import {
  MAX_SUPPLIER_TERM_DOCUMENT_LINES,
  SupplierTermDocumentTooLargeError,
  findProducts,
  replaceSupplierTermDocument,
  searchSupplierTerms,
  splitIntoPassages,
} from "./retrieval";

declare global {
  namespace Cloudflare {
    interface Env {
      SETTINGS_CACHE: KVNamespace;
    }
  }
}

const ROW_SCHEMA = z.record(z.string(), z.unknown());

// Shared by every tool that renders as the Report widget
// (get_import_status, approve_purchase_order) - see widgets/report.tsx
// for the matching React side of this contract. Each action calls
// back through app.callServerTool, the same pattern the Form widget
// uses for create_purchase_order.
const REPORT_ACTION_SCHEMA = z.object({
  label: z.string(),
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const REPORT_WIDGET_SCHEMA = z.object({
  title: z.string(),
  status: z.enum(["pending", "running", "waiting_approval", "approved", "done", "failed"]),
  summary: z.string().optional(),
  actions: z.array(REPORT_ACTION_SCHEMA).optional(),
});

const TABLE_WIDGET_SCHEMA = z.object({
  columns: z.array(z.object({ key: z.string(), label: z.string() })),
  rows: z.array(ROW_SCHEMA),
  nextCursor: z.string().nullable(),
});

// Called once per request by createMcpHandler, never reused across
// requests: nothing about one caller's request may leak into
// another's through this function or anything it closes over.
// Business data lives in Neon (see db.ts), not here, so every copy of
// this Worker sees the same data.
function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-21-stockroom", version: "0.1.0" },
    {
      // Runs before any tool handler on every retried multi-round-trip
      // call (see src/confirm.ts) - a requestState that fails HMAC
      // verification, has expired, or was bound to a different
      // company/user is rejected by the SDK itself, before
      // requireConfirmation's own payload check ever runs.
      requestState: { verify: verifyConfirmRequestState },
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      description: "List the companies you're a member of, and which one this chat is currently acting as.",
      outputSchema: z.object({ orgId: z.string(), role: z.string(), tier: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      return {
        content: [{ type: "text", text: `Acting as company ${ctx.orgId} (role: ${ctx.role}, tier: ${ctx.tier}).` }],
        structuredContent: { orgId: ctx.orgId, role: ctx.role, tier: ctx.tier },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      description:
        "Read your company's settings: currency and fiscal year start. Every company has settings, " +
        "even if nobody has changed them yet - unconfigured ones just read back the defaults.",
      outputSchema: z.object({ currency: z.string(), fiscalYearStart: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const cacheKey = tenantKey(ctx, "settings");
      const cached = await env.SETTINGS_CACHE.get(cacheKey);
      const settings = cached
        ? (JSON.parse(cached) as Awaited<ReturnType<typeof readCompanySettings>>)
        : await forTenant(ctx, async (client) => {
            const fresh = await readCompanySettings(client, ctx.orgId);
            await env.SETTINGS_CACHE.put(cacheKey, JSON.stringify(fresh), { expirationTtl: 300 });
            return fresh;
          });
      return {
        content: [{ type: "text", text: `Currency: ${settings.currency}, fiscal year starts ${settings.fiscalYearStart}.` }],
        structuredContent: settings,
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      description:
        "Change your company's currency or fiscal year start. Admins only - a non-admin gets a clear " +
        "error. Only the fields you pass are changed; the rest keep their current value.",
      inputSchema: {
        currency: z.string().length(3).optional().describe("ISO 4217 currency code, e.g. USD, EUR."),
        fiscalYearStart: z.iso.date().optional().describe("The date (YYYY-MM-DD) the fiscal year starts."),
      },
      outputSchema: z.object({ currency: z.string(), fiscalYearStart: z.string() }),
    },
    async ({ currency, fiscalYearStart }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to change its settings." }],
          isError: true,
        };
      }
      const settings = await forTenant(ctx, (client) => writeCompanySettings(client, ctx.orgId, { currency, fiscalYearStart }));
      await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings"));
      return {
        content: [{ type: "text", text: `Updated: currency ${settings.currency}, fiscal year starts ${settings.fiscalYearStart}.` }],
        structuredContent: settings,
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      description: "List every member of your company and their role. Admins only - a non-admin gets a clear error.",
      outputSchema: z.object({ members: z.array(z.object({ userId: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { orgId, role } = getTenantContext();
      if (role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to list its members." }], isError: true };
      }
      const { results } = await env.DB.prepare(
        "select member.userId as userId, user.email as email, member.role as role from member join user on user.id = member.userId where member.organizationId = ?",
      )
        .bind(orgId)
        .all<{ userId: string; email: string; role: string }>();
      return {
        content: [{ type: "text", text: results.map((m) => `${m.email} (${m.role})`).join("\n") }],
        structuredContent: { members: results },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      description:
        "Add an existing user to your company by email, with a role of 'admin' or 'member'. Admins " +
        "only. The person must already have signed in to this server at least once (so they have an " +
        "account) - this doesn't create a new account for them, and it doesn't send an email.",
      inputSchema: {
        email: z.email().describe("The exact email address they signed in with."),
        role: z.enum(["admin", "member"]).describe("The role to give them in your company."),
      },
      outputSchema: z.object({ userId: z.string(), email: z.string(), role: z.string() }),
    },
    async ({ email, role }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to invite a member." }], isError: true };
      }
      const user = await env.DB.prepare("select id from user where email = ?")
        .bind(email)
        .first<{ id: string }>();
      if (!user) {
        return {
          content: [{ type: "text", text: `No account found for ${email}. They need to sign in to this server once before you can add them.` }],
          isError: true,
        };
      }
      try {
        // addMember is the one organization-plugin endpoint that doesn't
        // require a Better Auth session - this server authenticates MCP
        // requests with an OAuth bearer token, never a session cookie.
        await (await getAuth()).api.addMember({ body: { userId: user.id, role, organizationId: ctx.orgId } });
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not add that member." }], isError: true };
      }
      return {
        content: [{ type: "text", text: `Added ${email} to your company as ${role}.` }],
        structuredContent: { userId: user.id, email, role },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      description:
        "Remove a member from your company by email. Admins only, and you can't remove yourself. " +
        "They lose access on their very next call - membership is re-checked against the database on " +
        "every request, never cached. Asks for confirmation first, since this can't be undone.",
      inputSchema: {
        email: z.email().describe("The exact email address of the member to remove."),
        confirmed: z
          .boolean()
          .optional()
          .describe(
            "Only set this on a second call, after being asked to confirm - needed only for a client " +
              "that can't show an interactive confirmation prompt.",
          ),
      },
      outputSchema: z.object({ removed: z.boolean() }),
    },
    async ({ email, confirmed }, mcpCtx) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to remove a member." }], isError: true };
      }
      const target = await env.DB.prepare(
        "select member.userId as userId, member.role as role from member " +
          "join user on user.id = member.userId where user.email = ? and member.organizationId = ?",
      )
        .bind(email, ctx.orgId)
        .first<{ userId: string; role: string }>();
      if (!target) {
        return { content: [{ type: "text", text: `${email} is not a member of your company.` }], isError: true };
      }
      if (target.userId === ctx.userId) {
        return { content: [{ type: "text", text: "You can't remove yourself. Have another admin do it." }], isError: true };
      }
      // Destructive and not easily undone - confirmed through the
      // step-16 multi-round-trip pattern, sealed to this exact company,
      // user, tool name and email.
      const needsConfirmation = await requireConfirmation(
        mcpCtx,
        "remove_member",
        { email, confirmed },
        `Remove ${email} from your company? They will lose access on their very next call. Reply with confirmed: true to proceed.`,
      );
      if (needsConfirmation) return needsConfirmation;
      await env.DB.prepare("delete from member where userId = ? and organizationId = ?")
        .bind(target.userId, ctx.orgId)
        .run();
      return {
        content: [{ type: "text", text: `Removed ${email} from your company.` }],
        structuredContent: { removed: true },
      };
    },
  );

  // ---- Core: products, stock levels, suppliers ----

  registerAppTool(
    server,
    "list_products",
    {
      description:
        "List your company's products with current stock on hand, newest-filtered-first by product id. " +
        "Pass lowStockOnly to see only products at or below their reorder point. Renders as an " +
        "interactive table.",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      inputSchema: {
        nameContains: z.string().min(1).optional().describe("Only products whose name contains this text."),
        lowStockOnly: z.boolean().optional().describe("Only products at or below their reorder point."),
        cursor: z.string().optional().describe("Pass the nextCursor from a previous call to get the next page."),
        limit: z.number().int().min(1).max(50).default(20).describe("Page size, 1 to 50."),
      },
      outputSchema: TABLE_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ nameContains, lowStockOnly, cursor, limit }) => {
      const ctx = getTenantContext();
      const result = await forTenant(ctx, (client) =>
        listProducts(client, { orgId: ctx.orgId, nameContains, lowStockOnly, cursor, limit }),
      );
      return {
        content: [
          {
            type: "text",
            text:
              result.products.length === 0
                ? "No products match."
                : result.products
                    .map((p) => `${p.sku}: ${p.name} - ${p.quantityOnHand} on hand (reorder at ${p.reorderPoint})`)
                    .join("\n"),
          },
        ],
        structuredContent: {
          columns: [
            { key: "sku", label: "SKU" },
            { key: "name", label: "Product" },
            { key: "quantityOnHand", label: "On hand" },
            { key: "reorderPoint", label: "Reorder at" },
          ],
          rows: result.products,
          nextCursor: result.nextCursor,
        },
      };
    },
  );

  registerAppTool(
    server,
    "list_suppliers",
    {
      description: "List your company's suppliers and their typical lead time. Renders as an interactive table.",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      outputSchema: TABLE_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const suppliers = await forTenant(ctx, (client) => listSuppliers(client, ctx.orgId));
      return {
        content: [
          {
            type: "text",
            text: suppliers.length === 0 ? "No suppliers yet." : suppliers.map((s) => `${s.name} (${s.leadTimeDays}d lead time)`).join("\n"),
          },
        ],
        structuredContent: {
          columns: [
            { key: "name", label: "Supplier" },
            { key: "leadTimeDays", label: "Lead time (days)" },
          ],
          rows: suppliers,
          nextCursor: null,
        },
      };
    },
  );

  registerAppTool(
    server,
    "get_dashboard_overview",
    {
      description:
        "A quick snapshot of how the stockroom is doing: total SKUs, how many are low on stock, how " +
        "many purchase orders are still pending, and the total value of stock on hand. Renders as a " +
        "KPI card.",
      _meta: { ui: { resourceUri: "ui://widgets/kpi-card.html" } },
      outputSchema: z.object({
        stats: z.array(z.object({ label: z.string(), value: z.string(), hint: z.string().optional() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const overview = await forTenant(ctx, (client) => getDashboardOverview(client, ctx.orgId));
      const stats = [
        { label: "Total SKUs", value: String(overview.totalSkus) },
        { label: "Low on stock", value: String(overview.lowStockCount) },
        { label: "Pending purchase orders", value: String(overview.pendingPurchaseOrders) },
        { label: "Stock value", value: overview.stockValue },
      ];
      return {
        content: [
          {
            type: "text",
            text: `${overview.totalSkus} SKUs, ${overview.lowStockCount} low on stock, ${overview.pendingPurchaseOrders} pending POs, stock value ${overview.stockValue}.`,
          },
        ],
        structuredContent: { stats },
      };
    },
  );

  // ---- Core: purchase orders (draft flow uses UserState - Extra: Durable Objects) ----

  server.registerTool(
    "new_purchase_order_form",
    {
      description:
        "Open an interactive form to create a new purchase order for an existing supplier - the user " +
        "fills in the supplier and items themselves. Use this when the user wants to place an order and " +
        "hasn't already stated every detail in the conversation; call create_purchase_order directly " +
        "instead when they have.",
      outputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => ({
      content: [{ type: "text", text: "Opened a form to create a new purchase order." }],
      structuredContent: {},
    }),
  );

  server.registerTool(
    "create_purchase_order",
    {
      description:
        "Record a new purchase order for an existing supplier in your company, with one or more line " +
        "items. Looks up each product by name - use find_products first if you don't have the exact name.",
      inputSchema: {
        supplierName: z.string().min(1).describe("The supplier's name, matched case-insensitively."),
        items: z
          .array(z.object({ productName: z.string().min(1), quantity: z.number().int().min(1) }))
          .min(1)
          .describe("One or more line items."),
      },
      outputSchema: z.object({
        poId: z.string(),
        supplierName: z.string(),
        items: z.array(z.object({ productName: z.string(), quantity: z.number(), unitCost: z.string(), lineTotal: z.string() })),
        orderTotal: z.string(),
      }),
    },
    async ({ supplierName, items }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      try {
        const po = await forTenant(ctx, (client) =>
          createPurchaseOrder(client, { orgId: ctx.orgId, userId: ctx.userId, supplierName, items }),
        );
        return {
          content: [
            {
              type: "text",
              text: `Created purchase order ${po.poId} for ${po.supplierName}: ${po.items.length} item${po.items.length === 1 ? "" : "s"}, total ${po.orderTotal}.`,
            },
          ],
          structuredContent: po,
        };
      } catch (error) {
        if (error instanceof PurchaseOrderValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "add_to_draft",
    {
      description:
        "Add one piece of a purchase order you're building up over several messages - a supplier name, " +
        "or one item. Call it again for each piece; call view_draft any time to see the whole thing so " +
        "far, and submit_draft when it's complete.",
      inputSchema: {
        supplierName: z.string().min(1).optional(),
        item: z.object({ productName: z.string().min(1), quantity: z.number().int().min(1) }).optional(),
      },
      outputSchema: z.object({
        supplierName: z.string().nullable(),
        items: z.array(z.object({ productName: z.string(), quantity: z.number() })),
      }),
    },
    async ({ supplierName, item }) => {
      const ctx = getTenantContext();
      const draft = await getUserStateStub(ctx).addToDraft({ supplierName, item });
      return {
        content: [{ type: "text", text: `Draft so far: ${draft.supplierName ?? "(no supplier yet)"}, ${draft.items.length} item(s).` }],
        structuredContent: { supplierName: draft.supplierName, items: draft.items },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      description: "See the purchase-order draft built up so far with add_to_draft.",
      outputSchema: z.object({
        supplierName: z.string().nullable(),
        items: z.array(z.object({ productName: z.string(), quantity: z.number() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const draft = await getUserStateStub(getTenantContext()).getDraft();
      return {
        content: [{ type: "text", text: `${draft.supplierName ?? "(no supplier yet)"}, ${draft.items.length} item(s).` }],
        structuredContent: { supplierName: draft.supplierName, items: draft.items },
      };
    },
  );

  server.registerTool(
    "clear_draft",
    { description: "Discard the purchase-order draft built up so far.", outputSchema: z.object({ cleared: z.boolean() }) },
    async () => {
      await getUserStateStub(getTenantContext()).clearDraft();
      return { content: [{ type: "text", text: "Draft cleared." }], structuredContent: { cleared: true } };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      description: "Submit the purchase-order draft built up with add_to_draft as a real purchase order.",
      outputSchema: z.object({
        poId: z.string(),
        supplierName: z.string(),
        items: z.array(z.object({ productName: z.string(), quantity: z.number(), unitCost: z.string(), lineTotal: z.string() })),
        orderTotal: z.string(),
      }),
    },
    async () => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      const draft = await getUserStateStub(ctx).getDraft();
      if (!draft.supplierName || draft.items.length === 0) {
        return { content: [{ type: "text", text: "The draft needs a supplier and at least one item before it can be submitted." }], isError: true };
      }
      try {
        const po = await forTenant(ctx, (client) =>
          createPurchaseOrder(client, { orgId: ctx.orgId, userId: ctx.userId, supplierName: draft.supplierName!, items: draft.items }),
        );
        await getUserStateStub(ctx).clearDraft();
        return {
          content: [{ type: "text", text: `Created purchase order ${po.poId} for ${po.supplierName}, total ${po.orderTotal}.` }],
          structuredContent: po,
        };
      } catch (error) {
        if (error instanceof PurchaseOrderValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  registerAppTool(
    server,
    "list_purchase_orders",
    {
      description: "List your company's most recent purchase orders and their status. Renders as an interactive table.",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      inputSchema: { limit: z.number().int().min(1).max(50).default(20) },
      outputSchema: TABLE_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const ctx = getTenantContext();
      const pos = await forTenant(ctx, (client) => listPurchaseOrders(client, ctx.orgId, limit));
      return {
        content: [
          { type: "text", text: pos.length === 0 ? "No purchase orders yet." : pos.map((po) => `${po.poId}: ${po.supplierName} - ${po.status} - ${po.orderTotal}`).join("\n") },
        ],
        structuredContent: {
          columns: [
            { key: "poId", label: "PO" },
            { key: "supplierName", label: "Supplier" },
            { key: "status", label: "Status" },
            { key: "orderTotal", label: "Total" },
          ],
          rows: pos,
          nextCursor: null,
        },
      };
    },
  );

  // Destructive (changes stock on hand and the PO's status for good) -
  // confirmed with step 16's elicitation pattern before it runs, the
  // Core "elicitation confirmations before destructive actions"
  // security requirement.
  registerAppTool(
    server,
    "approve_purchase_order",
    {
      description:
        "Approve a submitted purchase order: marks it received and records the stock receipt. Asks for " +
        "confirmation first, since this changes stock on hand. Admins only. Renders as a report card.",
      inputSchema: {
        poId: z.string().min(1),
        confirmed: z
          .boolean()
          .optional()
          .describe(
            "Only set this on a second call, after being asked to confirm - needed only for a client " +
              "that can't show an interactive confirmation prompt.",
          ),
      },
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      outputSchema: REPORT_WIDGET_SCHEMA,
    },
    async ({ poId, confirmed }, mcpCtx) => {
      const ctx = getTenantContext();
      if (ctx.role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to approve a purchase order." }], isError: true };
      }
      const confirmation = await requireConfirmation(
        mcpCtx,
        "approve_purchase_order",
        { poId, confirmed },
        `Approve purchase order ${poId}? This records the stock as received and can't be undone through this tool.`,
      );
      if (confirmation) return confirmation;

      try {
        await forTenant(ctx, (client) => approvePurchaseOrder(client, ctx.orgId, poId));
      } catch (error) {
        if (error instanceof PurchaseOrderNotFoundError || error instanceof PurchaseOrderValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
      return {
        content: [{ type: "text", text: `Purchase order ${poId} approved and received.` }],
        structuredContent: { title: `Purchase order ${poId}`, status: "done", summary: "Approved and stock received." },
      };
    },
  );

  // ---- Core: search by meaning ----

  server.registerTool(
    "search_supplier_terms",
    {
      description:
        "Search your company's supplier terms and return rules by meaning, not exact words - ask in " +
        "your own words, e.g. 'can we return damaged stock to this supplier?'. Returns up to three " +
        "passages, each with the document name, line number and similarity. If nothing is close enough, " +
        "returns no passages and abstained: true - say plainly that the terms don't cover this, rather " +
        "than guessing.",
      inputSchema: { question: z.string().min(1).describe("A question about supplier terms, in plain words.") },
      outputSchema: z.object({
        passages: z.array(z.object({ document: z.string(), line: z.number(), content: z.string(), similarity: z.number() })),
        abstained: z.boolean(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const ctx = getTenantContext();
      const embedding = await getEmbedder().embed(question);
      const { passages, abstained } = await forTenant(ctx, (client) => searchSupplierTerms(client, ctx.orgId, embedding));
      if (abstained) {
        return {
          content: [{ type: "text", text: "Nothing in your supplier terms is close enough to answer this - say plainly that the terms don't cover it, rather than guessing." }],
          structuredContent: { passages: [], abstained: true },
        };
      }
      return {
        content: [{ type: "text", text: passages.map((p) => `${p.document}, line ${p.line} (similarity ${p.similarity.toFixed(2)}): ${p.content}`).join("\n") }],
        structuredContent: { passages, abstained: false },
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      description:
        "Find your company's products by what they're for, not their exact name - e.g. 'something to " +
        "patch a leaky pipe' finds pipe sealant. Searches product descriptions by meaning, scoped to " +
        "your company.",
      inputSchema: { question: z.string().min(1).describe("What the product is for, in plain words.") },
      outputSchema: z.object({ products: z.array(z.object({ name: z.string(), description: z.string(), similarity: z.number() })) }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const ctx = getTenantContext();
      const embedding = await getEmbedder().embed(question);
      const products = await forTenant(ctx, (client) => findProducts(client, ctx.orgId, embedding));
      return {
        content: [
          { type: "text", text: products.length === 0 ? "No products with a description match that closely." : products.map((p) => `${p.name} (similarity ${p.similarity.toFixed(2)}): ${p.description}`).join("\n") },
        ],
        structuredContent: { products },
      };
    },
  );

  server.registerTool(
    "add_supplier_term_document",
    {
      description:
        `Add or replace a supplier terms document for your company. One line is one rule - split the ` +
        `document into short, numbered-feeling lines before pasting it in, since each line becomes one ` +
        `citeable passage. Replaces any existing document with the same name, in one transaction. ` +
        `Admins only. Limited to ${MAX_SUPPLIER_TERM_DOCUMENT_LINES} lines per document.`,
      inputSchema: {
        name: z.string().min(1).describe("The document's name, e.g. 'Acme Supply Terms'."),
        content: z.string().min(1).describe("The document's text, one rule per line."),
      },
      outputSchema: z.object({ documentId: z.string(), name: z.string(), version: z.number(), passageCount: z.number() }),
    },
    async ({ name, content }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to add a supplier terms document." }], isError: true };
      }
      const lines = splitIntoPassages(content);
      try {
        const embedder = getEmbedder();
        const result = await forTenant(ctx, (client) =>
          replaceSupplierTermDocument(client, ctx.orgId, name, lines, (line) => embedder.embed(line)),
        );
        return {
          content: [{ type: "text", text: `Saved "${result.name}" as version ${result.version} with ${result.passageCount} passages.` }],
          structuredContent: result,
        };
      } catch (error) {
        if (error instanceof SupplierTermDocumentTooLargeError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  // ---- Extra: Queues (bulk stock-count import) ----

  server.registerTool(
    "bulk_import_stock_count",
    {
      description:
        `Import a physical stock count from CSV text, instead of recording each adjustment one at a ` +
        `time. The CSV's first line must be exactly "sku,quantityCounted", and each row after it ` +
        `replaces that SKU's on-hand quantity with the counted figure (recorded as the difference against ` +
        `the current ledger, never a destructive overwrite). Returns an import ID right away; the rows ` +
        `are still being processed when this returns. Call get_import_status with that ID to check progress.`,
      inputSchema: { csv: z.string().min(1).describe("CSV text, header included. See the tool description for the exact header.") },
      outputSchema: z.object({ importId: z.string(), totalRows: z.number() }),
    },
    async ({ csv }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      let rows: ImportCsvRow[];
      try {
        rows = parseImportCsv(csv);
      } catch (error) {
        if (error instanceof ImportValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }

      const importId = await forTenant(ctx, (client) => recordImport(client, ctx.orgId, ctx.userId, rows.length));

      const envelope = { orgId: ctx.orgId, userId: ctx.userId, requestId: crypto.randomUUID() };
      const batches: ImportBatchMessage[] = [];
      for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
        batches.push({ envelope, importId, rows: rows.slice(start, start + IMPORT_BATCH_SIZE) });
      }
      await tracing.startActiveSpan("queue.send stock-imports", (span) => {
        span.setAttribute("queue.batch_count", batches.length);
        return env.STOCK_IMPORTS.sendBatch(batches.map((body) => ({ body })));
      });

      return {
        content: [{ type: "text", text: `Started import ${importId} with ${rows.length} row${rows.length === 1 ? "" : "s"}, in ${batches.length} batch${batches.length === 1 ? "" : "es"}. Call get_import_status with importId "${importId}" to check progress.` }],
        structuredContent: { importId, totalRows: rows.length },
      };
    },
  );

  registerAppTool(
    server,
    "get_import_status",
    {
      description:
        "Check progress on a bulk_import_stock_count call: how many rows are done, how many failed and " +
        "why, and whether the import has finished. Only reports imports started by your own company. " +
        "Renders as a report card.",
      inputSchema: { importId: z.string().min(1).describe("The importId returned by bulk_import_stock_count.") },
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      outputSchema: REPORT_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ importId }) => {
      const ctx = getTenantContext();
      const status = await forTenant(ctx, (client) => getImportStatus(client, ctx.orgId, importId));
      if (!status) {
        return { content: [{ type: "text", text: `No import with ID "${importId}" for your company.` }], isError: true };
      }
      const summary = `${status.rowsDone} done, ${status.rowsFailed} failed out of ${status.totalRows}` + (status.failures.length > 0 ? `. First failure: row ${status.failures[0]!.rowNumber} - ${status.failures[0]!.error}` : "");
      return {
        content: [{ type: "text", text: status.finished ? `Import ${importId} finished: ${summary}.` : `Import ${importId} in progress: ${summary} so far.` }],
        structuredContent: { title: `Import ${importId}`, status: status.finished ? "done" : "running", summary },
      };
    },
  );

  // ---- Core: billing ----

  registerAppTool(
    server,
    "get_my_plan",
    {
      description:
        "See your company's current plan, this month's usage against its monthly limit, and the other " +
        "plans available. Renders as a KPI card. No checkout happens here - call upgrade_plan from the " +
        "chat to change plans.",
      _meta: { ui: { resourceUri: "ui://widgets/kpi-card.html" } },
      outputSchema: z.object({ stats: z.array(z.object({ label: z.string(), value: z.string(), hint: z.string().optional() })) }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const billing = await forTenant(ctx, (client) => readBillingInfo(client, ctx.orgId));
      const usage = await getCompanyUsageStub(ctx).getUsage();
      const limit = PLAN_LIMITS[billing.plan];
      const stats = [
        { label: "Plan", value: billing.plan },
        { label: "Usage this month", value: `${usage.count} / ${limit} calls` },
        { label: "Period", value: usage.period },
      ];
      return {
        content: [{ type: "text", text: `Plan: ${billing.plan}. Usage this month: ${usage.count} of ${limit} calls (${usage.period}).` }],
        structuredContent: { stats },
      };
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      description:
        "Upgrade (or switch) your company's plan. Opens Stripe Checkout at a URL outside this chat - " +
        "card details are never entered here. The plan itself only changes once Stripe confirms the " +
        "payment through its own webhook; call get_my_plan afterward to confirm it took effect. Admins " +
        "only - a non-admin gets a clear error.",
      inputSchema: { plan: z.enum(PLANS.filter((p) => p !== "free") as ["pro", "team"]).describe("The plan to switch to.") },
    },
    async ({ plan }, mcpCtx) => {
      const ctx = getTenantContext();
      if (ctx.role !== "admin") {
        return { content: [{ type: "text", text: "You must be an admin of this company to change its plan." }], isError: true };
      }
      const url = await createUpgradeCheckoutUrl(ctx.orgId, plan as "pro" | "team");
      const message = `Opening Stripe Checkout to switch your company to the ${plan} plan ($${PLAN_PRICE_USD[plan as Plan]}/month).`;
      if (!clientSupportsElicitation(mcpCtx, "url")) {
        // AGENTS.md's "plain two-call fallback for clients without
        // elicitation": a client that can't open a URL interactively
        // still gets the real Checkout URL, as plain text, to open
        // itself. Nothing to confirm on a second call here - the plan
        // only changes once Stripe's own webhook fires, never from a
        // client round-trip, so there's no confirmation state to seal.
        return { content: [{ type: "text", text: `${message} Open this URL to complete checkout: ${url}` }] };
      }
      return inputRequired({
        inputRequests: {
          checkout: inputRequired.elicitUrl({ message, url }),
        },
      });
    },
  );

  registerAppResource(
    server,
    "Table",
    "ui://widgets/table.html",
    { description: "An interactive table. Reused by list_products, list_suppliers and list_purchase_orders." },
    async () => ({ contents: [{ uri: "ui://widgets/table.html", mimeType: RESOURCE_MIME_TYPE, text: tableHtml }] }),
  );

  registerAppResource(
    server,
    "Form",
    "ui://widgets/form.html",
    { description: "An interactive form to create a new purchase order." },
    async () => ({ contents: [{ uri: "ui://widgets/form.html", mimeType: RESOURCE_MIME_TYPE, text: formHtml }] }),
  );

  registerAppResource(
    server,
    "KPI Card",
    "ui://widgets/kpi-card.html",
    { description: "A compact grid of labeled numeric stats." },
    async () => ({ contents: [{ uri: "ui://widgets/kpi-card.html", mimeType: RESOURCE_MIME_TYPE, text: kpiCardHtml }] }),
  );

  registerAppResource(
    server,
    "Report",
    "ui://widgets/report.html",
    { description: "A job/report status card, with an action button when one applies." },
    async () => ({ contents: [{ uri: "ui://widgets/report.html", mimeType: RESOURCE_MIME_TYPE, text: reportHtml }] }),
  );

  return server;
}

// Built once, at module scope, when the Worker starts. The handler
// itself holds no per-request state — it just calls `createServer`
// fresh for every request and serves that instance over Streamable
// HTTP at /mcp.
const handler = createMcpHandler(createServer);

function jsonRpcError(status: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// A refused tool call is a normal, successful JSON-RPC response whose
// *result* is a tool error (isError: true) - not a transport-level
// JSON-RPC error the way jsonRpcError above is for a request that
// never resolved to a real tool at all (no member, no company). The
// tool WAS found; it just isn't allowed to run yet. Echoes the
// request's own id, same as any other tools/call response must.
function planLimitResponse(requestId: unknown, gate: { plan: string; used: number; limit: number }): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      result: {
        content: [
          {
            type: "text",
            text: `Your company has used ${gate.used} of its ${gate.limit} monthly tool calls on the ${gate.plan} plan. Call upgrade_plan to raise this limit, or wait for next month's reset.`,
          },
        ],
        isError: true,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

export default {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/billing/success") {
      return billingSuccessPage();
    }
    if (url.pathname === "/billing/cancel") {
      return billingCancelPage();
    }
    // Outside requireMcpAuth entirely - Stripe authenticates this
    // request with its own signature (verified inside
    // handleStripeWebhook), never an MCP access token.
    if (url.pathname === "/stripe/webhook" && request.method === "POST") {
      return handleStripeWebhook(request);
    }

    if (url.pathname === "/login") {
      return loginPage(url.search.slice(1));
    }
    if (url.pathname === "/consent") {
      return consentPage(url.searchParams);
    }

    if (url.pathname === "/mcp") {
      const protectedMcp = requireMcpAuth(
        await getAuth(),
        async (req, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : undefined;
          if (!userId) {
            return jsonRpcError(403, "This token has no subject.");
          }
          // The OAuth access token carries only the standard claims
          // (sub, aud, client_id, scope, ...) - the caller's company
          // and role are both looked up here, fresh on every request,
          // from the verified userId alone - never cached, never
          // baked into the token, and never taken from a tool
          // argument.
          const member = await env.DB.prepare(
            "select organizationId, role from member where userId = ? limit 1",
          )
            .bind(userId)
            .first<{ organizationId: string; role: string }>();
          if (!member) {
            return jsonRpcError(403, "You are no longer a member of any company.");
          }
          const tier = await withSharedClient((client) => resolveTier(client, member.organizationId));
          const tenantContext: TenantContext = { userId, orgId: member.organizationId, role: member.role, tier };
          return tenantStorage.run(tenantContext, async () => {
            const toolCall = await extractToolCall(req.clone());
            if (!toolCall) {
              return handler(req as Parameters<typeof handler>[0], env, ctx);
            }
            const { id: requestId, toolName } = toolCall;

            const gate = await checkPlanAndUsage(tenantContext);
            if (!gate.allowed) {
              return planLimitResponse(requestId, gate);
            }

            const start = Date.now();
            try {
              const response = await handler(req as Parameters<typeof handler>[0], env, ctx);
              logToolCall({
                event: "tool_call",
                tool: toolName,
                ...toolCallContext(tenantContext),
                durationMs: Date.now() - start,
                status: response.status,
                outcome: response.ok ? "ok" : "error",
              });
              return response;
            } catch (error) {
              logToolCall({
                event: "tool_call",
                tool: toolName,
                ...toolCallContext(tenantContext),
                durationMs: Date.now() - start,
                outcome: "error",
                errorType: error instanceof Error ? error.constructor.name : "UnknownError",
              });
              throw error;
            }
          });
        },
        { resource: getMcpResource() },
      );
      return protectedMcp(request);
    }

    return (await getAuth()).handler(request);
  },

  // The consumer side of bulk_import_stock_count's producer. Each
  // message is acked or retried on its own - one bad message in a
  // batch never holds up the others - and every row inside a message
  // is processed in one transaction (forTenant), so a message that
  // fails partway through rolls back cleanly and is safe to retry
  // whole.
  async queue(batch) {
    for (const message of batch.messages) {
      const { envelope, importId, rows } = message.body as ImportBatchMessage;
      try {
        await processImportBatch(envelope, importId, rows);
        message.ack();
      } catch (error) {
        console.error(`import batch for ${importId} failed, retrying:`, error);
        message.retry();
      }
    }
  },
} satisfies ExportedHandler;

// Re-resolves the tier and re-checks that the import really belongs to
// this company before writing anything - the queued message's
// envelope is data from an earlier request, not something this
// background call re-verifies by trusting it outright, the same
// principle as every tool's "no company ID as input" rule.
async function processImportBatch(
  envelope: { orgId: string; userId: string },
  importId: string,
  rows: ImportCsvRow[],
): Promise<void> {
  const tier = await withSharedClient((client) => resolveTier(client, envelope.orgId));
  const ctx: TenantContext = { orgId: envelope.orgId, userId: envelope.userId, role: "member", tier };

  await forTenant(ctx, async (client) => {
    const belongsToCompany = await importBelongsToOrg(client, ctx.orgId, importId);
    if (!belongsToCompany) {
      console.error(`import ${importId} does not belong to org ${ctx.orgId}; dropping message`);
      return;
    }

    for (const row of rows) {
      if (await rowAlreadyProcessed(client, ctx.orgId, importId, row.rowNumber)) {
        continue; // at-least-once redelivery of a row already recorded
      }
      try {
        const movementId = await applyStockCount(client, ctx.orgId, row.sku, row.quantityCounted);
        await recordRowResult(client, ctx.orgId, importId, row.rowNumber, { status: "done", movementId });
      } catch (error) {
        if (error instanceof ProductNotFoundError) {
          await recordRowResult(client, ctx.orgId, importId, row.rowNumber, { status: "failed", error: error.message });
        } else {
          throw error; // a real/transient failure - let the whole message retry
        }
      }
    }
  });
}

// Wrangler requires a Durable Object class to be exported from the
// Worker's main module (see wrangler.jsonc's durable_objects binding).
export { UserState } from "./user-state";
export { CompanyUsage } from "./company-usage";
