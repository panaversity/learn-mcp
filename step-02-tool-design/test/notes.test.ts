import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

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
  error?: { message?: string };
};

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResponse> {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { name, arguments: args }
      })
    })
  );

  expect(response.status).toBe(200);

  const responseText = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const jsonText = contentType.includes("text/event-stream")
    ? responseText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
        .trim()
    : responseText;

  expect(jsonText).toBeDefined();

  return JSON.parse(jsonText!) as ToolResponse;
}

describe("notes tools", () => {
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
