import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth, authConfigured, resource } from "./auth";
import { consentPageResponse, signInPageResponse } from "./auth-pages";
import { resolveTenantPrincipal } from "./tenant";
import { registerSalesTools } from "./sales-tools";

function createMcpServer(principal: Awaited<ReturnType<typeof resolveTenantPrincipal>>, databaseUrl: string | undefined) {
  if (!principal) throw new Error("A verified company membership is required to create an MCP server.");
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0" });
  registerSalesTools(server, principal, databaseUrl);
  return server;
}

export default {
  async fetch(request, env, ctx) {
    if (!authConfigured) {
      return new Response("Set BETTER_AUTH_URL and BETTER_AUTH_SECRET before using this server.", { status: 503 });
    }

    const pathname = new URL(request.url).pathname;
    if (pathname === "/sign-in") return signInPageResponse();
    if (pathname === "/consent") return consentPageResponse(request);

    if (pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
      }
      const protectedHandler = requireMcpAuth(auth, async (authorizedRequest, claims) => {
        const principal = await resolveTenantPrincipal(claims, env.AUTH_DB);
        if (!principal) {
          return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message: "Forbidden: the access token has no current company membership." } }, { status: 403 });
        }
        const handler = createMcpHandler(
          () => createMcpServer(principal, env.HYPERDRIVE?.connectionString),
          { route: "/mcp" }
        );
        return handler(authorizedRequest, env, ctx);
      }, { resource });
      return protectedHandler(request);
    }

    const authResponse = await auth.handler(request);
    if (authResponse.status !== 404) return authResponse;
    return new Response("Not found", { status: 404 });
  }
} satisfies ExportedHandler<Env>;
