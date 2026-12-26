import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";

type Note = {
  id: string;
  text: string;
  category: string;
  createdAt: string;
};

type ToolResponse = {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: unknown;
    isError?: boolean;
  };
  error?: { code?: number; message?: string; data?: unknown };
};

type McpResponse = {
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
};

const testUserId = "step4-test-user";
const secondUserId = "step4-test-user-two";
const testOrgId = "step4-test-org";
let bearerToken = "";

async function createTestToken(userId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: {
      payload: {
        sub: userId,
        iss: issuer,
        aud: resource,
        azp: "step4-vitest-client",
        orgId: testOrgId
      }
    }
  });
  return signed.token;
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS \"${table}\"`).run();
  }
  for (const sql of [initialAuthMigration, fixAuthMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const userColumns = await env.AUTH_DB.prepare("PRAGMA table_info(user)").all<{ name: string }>();
  const tableNames = await env.AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all<{ name: string }>();
  expect(userColumns.results?.map((column) => column.name)).toContain("emailVerified");
  expect(tableNames.results?.map((table) => table.name)).toContain("oauthClient");
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)").bind(testUserId, "Step 4 Test User", "step4-test@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)").bind(secondUserId, "Step 4 Second User", "step4-test-two@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)").bind(testOrgId, "Step 4 Test Company", "step4-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)").bind("step4-test-membership", testOrgId, testUserId, "member", now).run();
  await env.AUTH_DB.prepare("INSERT OR REPLACE INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)").bind("step4-test-membership-two", testOrgId, secondUserId, "member", now).run();
  bearerToken = await createTestToken(testUserId);
});

async function sendMcp(
  method: string,
  params: Record<string, unknown> = {},
  token = bearerToken
): Promise<Response> {
  return exports.default.fetch(
    new Request("http://localhost:5173/mcp", {
      method: "POST",
      headers: {
        host: "localhost:5173",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method,
        params
      })
    })
  );
}

async function callMcp(
  method: string,
  params: Record<string, unknown> = {},
  token = bearerToken
): Promise<McpResponse> {
  const response = await sendMcp(method, params, token);

  const responseText = await response.text();
  expect(response.status, `MCP HTTP ${response.status}: ${responseText}; challenge=${response.headers.get("www-authenticate")}`).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;

  expect(jsonText).toBeDefined();

  return JSON.parse(jsonText!) as McpResponse;
}

async function callTool(name: string, args: Record<string, unknown>, token = bearerToken): Promise<ToolResponse> {
  return (await callMcp("tools/call", { name, arguments: args }, token)) as ToolResponse;
}

describe("notes tools", () => {
  it("prevents one user from reading another user's note", async () => {
    const created = await callTool("create_note", { text: "Private note for the first user.", category: "general" });
    const note = created.result?.structuredContent as Note;
    const secondUserToken = await createTestToken(secondUserId);
    const read = await callTool("get_note", { id: note.id }, secondUserToken);
    expect(read.result?.isError).toBe(true);
    expect(read.result?.content?.[0]?.text).toContain(`No note with ID "${note.id}"`);
    const listed = await callTool("list_notes", { limit: 50 }, secondUserToken);
    const page = listed.result?.structuredContent as { notes: Array<{ id: string }> };
    expect(page.notes.some((item) => item.id === note.id)).toBe(false);
  });

  it("denies company-member listing to a member with a 403-style tool error", async () => {
    const response = await callTool("list_company_members", {});
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("403 Forbidden");
    expect(response.result?.content?.[0]?.text).toContain("admin role");
  });

  it("stores, lists, reads and deletes notes across requests", async () => {
    const inputs = [
      { text: "Called Ali at Karachi Foods, wants a price list on Friday.", category: "sales" },
      { text: "Support ticket: printer offline at the Lahore warehouse.", category: "support" },
      { text: "Invoice 1042 is due on the 20th.", category: "billing" },
      { text: "Remember to ask about the new delivery schedule.", category: "general" },
      { text: "Ali confirmed the order for 40 cartons.", category: "sales" }
    ];

    const created = await Promise.all(
      inputs.map(async (input) => {
        const response = await callTool("create_note", input);
        expect(response.result?.isError).toBeFalsy();

        const note = response.result?.structuredContent as Note;
        expect(note.text).toBe(input.text);
        expect(note.category).toBe(input.category);
        expect(note.id).toBeTruthy();
        expect(note.createdAt).toBeTruthy();

        return note;
      })
    );

    const listed = await callTool("list_notes", { limit: 50 });
    expect(listed.result?.isError).toBeFalsy();

    const page = listed.result?.structuredContent as {
      notes: Array<{ id: string; preview: string; category: string }>;
    };
    const listedIds = new Set(page.notes.map((note) => note.id));

    for (const note of created) {
      expect(listedIds.has(note.id)).toBe(true);
    }

    const read = await Promise.all(
      created.map(async (note) => {
        const response = await callTool("get_note", { id: note.id });
        expect(response.result?.isError).toBeFalsy();
        return response.result?.structuredContent as Note;
      })
    );

    expect(read.map((note) => note.text)).toEqual(inputs.map((input) => input.text));

    await Promise.all(
      created.map(async (note) => {
        const response = await callTool("delete_note", { id: note.id });
        expect(response.result?.isError).toBeFalsy();
        expect(response.result?.structuredContent).toEqual({ id: note.id, deleted: true });
      })
    );

    const missing = await callTool("get_note", { id: created[0]!.id });
    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns a useful error when a note does not exist", async () => {
    const response = await callTool("get_note", { id: "00000000-0000-4000-8000-000000000000" });

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns a useful error when deleting a note that does not exist", async () => {
    const response = await callTool("delete_note", {
      id: "00000000-0000-4000-8000-000000000000"
    });

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("nothing was deleted");
    expect(response.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns a clear error result for invalid input instead of crashing", async () => {
    const response = await callTool("get_note", {});

    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
    expect(response.result?.content?.[0]?.text).toContain("get_note");
  });
});

describe("MCP authorization", () => {
  it("returns a 401 challenge with protected-resource discovery when the token is missing", async () => {
    const response = await sendMcp("tools/list", {}, "");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("rejects an invalid token with the discovery challenge", async () => {
    const response = await sendMcp("tools/list", {}, "not-a-valid-token");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("invalid_token");
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });
});

type ResourceListing = {
  uri: string;
  name: string;
  title?: string;
  mimeType?: string;
  annotations?: { lastModified?: string };
};

type ResourceListResponse = {
  result?: { resources: ResourceListing[] };
  error?: { code?: number; message?: string; data?: unknown };
};

type ReadResourceResponse = {
  result?: { contents: Array<{ uri: string; mimeType: string; text: string }> };
  error?: { code?: number; message?: string; data?: unknown };
};

describe("notes resources", () => {
  it("lists notes as note://{id} resources and reads one by URI", async () => {
    const text = "Resource rounds: ask about the Q1 price list.";
    const created = await callTool("create_note", { text, category: "sales" });
    const note = created.result?.structuredContent as Note;

    const templates = await callMcp("resources/templates/list");
    const templateList = templates.result?.resourceTemplates as Array<{
      name: string;
      uriTemplate: string;
    }>;
    expect(templateList.map((template) => template.uriTemplate)).toContain("note://{id}");

    const listed = (await callMcp("resources/list")) as ResourceListResponse;
    const resource = listed.result?.resources.find(
      (item) => item.uri === `note://${note.id}`
    );

    expect(resource).toBeDefined();
    expect(resource?.name).toBe(note.id);
    expect(resource?.mimeType).toBe("text/plain");
    expect(resource?.title).toContain("Resource rounds");
    expect(resource?.annotations?.lastModified).toBe(note.createdAt);

    const read = (await callMcp("resources/read", {
      uri: `note://${note.id}`
    })) as ReadResourceResponse;

    expect(read.error).toBeUndefined();
    expect(read.result?.contents).toHaveLength(1);
    expect(read.result?.contents[0]?.uri).toBe(`note://${note.id}`);
    expect(read.result?.contents[0]?.mimeType).toBe("text/plain");
    expect(read.result?.contents[0]?.text).toBe(text);
  });

  it("removes a deleted note from the resource list and read", async () => {
    const created = await callTool("create_note", {
      text: "Delete me from the resource list.",
      category: "general"
    });
    const note = created.result?.structuredContent as Note;

    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.result?.isError).toBeFalsy();

    const listed = (await callMcp("resources/list")) as ResourceListResponse;
    expect(listed.result?.resources.some((item) => item.uri === `note://${note.id}`)).toBe(false);

    const read = (await callMcp("resources/read", {
      uri: `note://${note.id}`
    })) as ReadResourceResponse;

    expect(read.error?.code).toBe(-32602);
    expect(read.error?.data).toEqual({ uri: `note://${note.id}` });
  });

  it("returns JSON-RPC -32602 for a note resource that does not exist", async () => {
    const uri = "note://00000000-0000-4000-8000-000000000000";
    const response = (await callMcp("resources/read", { uri })) as ReadResourceResponse;

    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toContain("No note with ID");
    expect(response.error?.data).toEqual({ uri });
  });
});

type PromptListResponse = {
  result?: {
    prompts: Array<{
      name: string;
      description?: string;
      arguments?: Array<{ name: string; required?: boolean }>;
    }>;
  };
  error?: { code?: number; message?: string; data?: unknown };
};

type PromptGetResponse = {
  result?: {
    description?: string;
    messages: Array<{
      role: string;
      content: { type: string; text: string };
    }>;
  };
  error?: { code?: number; message?: string; data?: unknown };
};

describe("notes prompts", () => {
  it("lists summarize_notes with an optional tag argument", async () => {
    const listed = (await callMcp("prompts/list")) as PromptListResponse;
    const prompt = listed.result?.prompts.find((item) => item.name === "summarize_notes");

    expect(prompt).toBeDefined();
    expect(prompt?.description).toContain("summary");

    const tag = prompt?.arguments?.find((argument) => argument.name === "tag");
    expect(tag).toBeDefined();
    expect(tag?.required).not.toBe(true);
  });

  it("returns messages that tell the model to use the notes tools and resources", async () => {
    const response = (await callMcp("prompts/get", {
      name: "summarize_notes"
    })) as PromptGetResponse;

    expect(response.error).toBeUndefined();
    expect(response.result?.messages).toHaveLength(1);

    const message = response.result?.messages[0];
    expect(message?.role).toBe("user");
    expect(message?.content.type).toBe("text");
    expect(message?.content.text).toContain("all saved notes");
    expect(message?.content.text).toContain("list_notes");
    expect(message?.content.text).toContain("get_note");
    expect(message?.content.text).toContain("note://{id}");
    expect(message?.content.text).toContain("Do not invent notes");
  });

  it("fills the tag into the prompt messages", async () => {
    const response = (await callMcp("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "sales" }
    })) as PromptGetResponse;

    expect(response.error).toBeUndefined();
    expect(response.result?.description).toContain('"sales"');

    const text = response.result?.messages[0]?.content.text;
    expect(text).toContain('tagged or about "sales"');
    expect(text).toContain('passing "sales" as category');
  });
});
