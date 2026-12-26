import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Send one JSON-RPC request to /mcp and return the parsed JSON-RPC reply.
// The server answers as a server-sent event ("data: {...}"), so we read that line.
async function rpc(method: string, params: unknown, id = 1) {
  const res = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(dataLine ? dataLine.slice(5).trim() : text);
}

describe("step 03 resources", () => {
  it("offers the note://{id} resource template", async () => {
    const reply = await rpc("resources/templates/list", {});
    const templates = reply.result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate);
    expect(templates).toContain("note://{id}");
  });

  it("lists a new note as a resource, reads its text back, and drops it after delete", async () => {
    const created = await rpc("tools/call", {
      name: "create_note",
      arguments: { text: "Call Ali about the Crown inverter quote" },
    });
    const id: string = created.result.structuredContent.id;

    const listed = await rpc("resources/list", {});
    const uris = listed.result.resources.map((r: { uri: string }) => r.uri);
    expect(uris).toContain(`note://${id}`);

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.result.contents[0].uri).toBe(`note://${id}`);
    expect(read.result.contents[0].text).toContain("Call Ali about the Crown inverter quote");

    await rpc("tools/call", { name: "delete_note", arguments: { id } });
    const after = await rpc("resources/list", {});
    const urisAfter = after.result.resources.map((r: { uri: string }) => r.uri);
    expect(urisAfter).not.toContain(`note://${id}`);
  });

  it("gives an error when a note resource does not exist", async () => {
    const reply = await rpc("resources/read", { uri: "note://does-not-exist" });
    expect(reply.error).toBeDefined();
  });
});

describe("step 03 prompt", () => {
  it("lists the summarize_notes prompt with an optional tag argument", async () => {
    const reply = await rpc("prompts/list", {});
    const prompt = reply.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    const tag = prompt.arguments.find((a: { name: string }) => a.name === "tag");
    expect(tag).toBeDefined();
    expect(tag.required).toBeFalsy();
  });

  it("builds a message that points the model at the notes tools, and uses the tag", async () => {
    const plain = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(plain.result.messages[0].role).toBe("user");
    expect(plain.result.messages[0].content.text).toContain("list_notes");

    const tagged = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "inverter" } });
    expect(tagged.result.messages[0].content.text).toContain("inverter");
  });
});