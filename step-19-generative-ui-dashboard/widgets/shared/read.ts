import type { CallToolResult } from "@modelcontextprotocol/server";

/** The first text content item: the tool's fallback answer for hosts without apps. */
export function textOf(result: CallToolResult): string | null {
  const first = result.content?.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : null;
}

/**
 * Read a tool result's structuredContent with a shape check. Returns null when
 * the result carries no structured data the widget understands, so the caller
 * shows the text fallback instead of an empty screen.
 */
export function readStructured<T>(
  result: CallToolResult,
  parse: (raw: Record<string, unknown>) => T | null
): T | null {
  const raw = result.structuredContent;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return parse(raw as Record<string, unknown>);
}
