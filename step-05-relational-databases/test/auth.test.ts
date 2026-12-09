import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { signIn } from "./helpers/sign-in";

const ORIGIN = "http://localhost:8787";
const PROTOCOL_VERSION = "2026-07-28";

/** Calls a tool on /mcp, with or without an access token. */
async function callTool(name: string, token?: string): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        // Real clients always send Host. For a localhost URL the MCP handler
        // requires it (protection against DNS rebinding), so the test sends it too.
        Host: "localhost:8787",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
          name,
          arguments: {},
        },
      }),
    }),
  );
}

/** Reads a JSON-RPC response sent either as plain JSON or as one SSE event. */
async function body(response: Response): Promise<any> { // any: test-only, results vary by method
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join(""));
  }
  return JSON.parse(text);
}

describe("discovery", () => {
  it("publishes protected-resource metadata that points at our authorization server", async () => {
    const res = await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [`${ORIGIN}/api/auth`],
    });
  });

  it("publishes authorization-server metadata with CIMD preferred and DCR as the fallback", async () => {
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth"]) {
      const res = await exports.default.fetch(`${ORIGIN}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        issuer: `${ORIGIN}/api/auth`,
        client_id_metadata_document_supported: true,
        registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
        code_challenge_methods_supported: ["S256"],
      });
    }
  });
});

describe("protected /mcp", () => {
  it("answers 401 with a WWW-Authenticate header that says where to sign in", async () => {
    const res = await callTool("get_current_user");
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("rejects a token that isn't one of ours", async () => {
    const res = await callTool("get_current_user", "not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("tells the tools who is calling: the user, the company chosen at connect time and the role", async () => {
    const user = await signIn("Ayesha");
    const res = await callTool("get_current_user", user.token);
    expect(res.status).toBe(200);
    expect((await body(res)).result.structuredContent).toEqual({
      userId: user.userId,
      companyId: user.orgId,
      companyName: "Ayesha's company",
      role: "admin", // the creator of a personal company is its admin
    });
  });

  it("reads the role from the database on every request, so a demotion applies on the next call", async () => {
    const user = await signIn("Bilal");
    await env.DB.prepare(`update "member" set "role" = 'member' where "userId" = ? and "organizationId" = ?`)
      .bind(user.userId, user.orgId)
      .run();
    const res = await callTool("get_current_user", user.token);
    expect((await body(res)).result.structuredContent.role).toBe("member");
  });

  it("refuses a valid token once the user has been removed from the company", async () => {
    const user = await signIn("Chen");
    await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`)
      .bind(user.userId, user.orgId)
      .run();
    const res = await callTool("get_current_user", user.token);
    expect(res.status).toBe(403);
    expect((await body(res)).error.message).toContain("no longer a member");
  });
});
