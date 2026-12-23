import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signIn, type SignedIn } from "./helpers/sign-in";

const ORIGIN = "http://localhost:8787";
const PROTOCOL_VERSION = "2026-07-28";

type RpcResponse = { result?: any; error?: { code: number; message: string; data?: any } }; // any: test-only, results vary by method

let nextId = 9000;
/** Sends one MCP request to /mcp as the given user. */
async function rpc(user: SignedIn, method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
  const name = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : undefined;
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${user.token}`,
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
          ...params,
        },
      }),
    }),
  );
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join(""));
  }
  return JSON.parse(text);
}

const tool = (user: SignedIn, name: string, args: Record<string, unknown> = {}) =>
  rpc(user, "tools/call", { name, arguments: args });

// Three people: Ali is the admin of Karachi Foods, Sara is a member of the same
// company, and Omar runs a different company.
let ali: SignedIn;
let sara: SignedIn;
let omar: SignedIn;
beforeAll(async () => {
  ali = await signIn("Ali");
  sara = await signIn("Sara", { joinOrgId: ali.orgId });
  omar = await signIn("Omar");
});

describe("notes belong to one user", () => {
  it("keeps a note away from a colleague in the same company and from another company", async () => {
    const created = await tool(ali, "create_note", { title: "Private: pricing for Lahore Traders", body: "Can go down to 7%.", tag: "general" });
    const id = created.result.structuredContent.id as string;

    for (const other of [sara, omar]) {
      // Reading it by id finds nothing: the key is built from the caller's own IDs.
      const read = await tool(other, "get_note", { id });
      expect(read.result.isError).toBe(true);
      expect(read.result.structuredContent).toBeUndefined();

      // It never appears in their list or their resources.
      const listed = await tool(other, "list_notes");
      expect(listed.result.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(id);
      const resources = await rpc(other, "resources/list");
      expect(resources.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${id}`);
      const resource = await rpc(other, "resources/read", { uri: `note://${id}` });
      expect(resource.error?.code).toBe(-32602);

      // And they can't delete it.
      const deleted = await tool(other, "delete_note", { id });
      expect(deleted.result.isError).toBe(true);
      expect(deleted.result.content[0].text).toContain("nothing was deleted");
    }

    // The owner still has it, untouched.
    const own = await tool(ali, "get_note", { id });
    expect(own.result.structuredContent.body).toBe("Can go down to 7%.");
  });
});

describe("list_company_members is admin-only", () => {
  it("refuses a member with a clear 403-style error", async () => {
    const res = await tool(sara, "list_company_members");
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("Forbidden (403)");
    expect(res.result.structuredContent).toBeUndefined();
  });

  it("shows an admin the people in their own company only", async () => {
    const res = await tool(ali, "list_company_members");
    expect(res.result.isError).toBeFalsy();
    const members = res.result.structuredContent.members as { email: string; role: string }[];
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: ali.email, role: "admin" }),
        expect.objectContaining({ email: sara.email, role: "member" }),
      ]),
    );
    expect(members.map((m) => m.email)).not.toContain(omar.email);
  });
});
