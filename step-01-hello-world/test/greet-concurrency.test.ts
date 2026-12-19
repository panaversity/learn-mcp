import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("greet tool request isolation", () => {
  it("returns the matching greeting for 20 concurrent calls", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Learner ${index + 1}`);

    const responses = await Promise.all(
      names.map(async (name, index) => {
        const response = await exports.default.fetch(
          new Request("https://example.com/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream"
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: index + 1,
              method: "tools/call",
              params: {
                name: "greet",
                arguments: { name }
              }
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

        return JSON.parse(jsonText!) as {
          result?: {
            structuredContent?: { greeting: string };
          };
        };
      })
    );

    expect(
      responses.map((response) => response.result?.structuredContent?.greeting)
    ).toEqual(names.map((name) => `Hello, ${name}!`));
  });
});
