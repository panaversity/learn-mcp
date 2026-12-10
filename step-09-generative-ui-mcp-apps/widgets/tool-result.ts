/**
 * Extract tool output from an MCP Apps `toolresult` notification. Servers return `structuredContent`
 * (registerAppTool output schema); fall back to a JSON `content[0].text`. Returns {} if nothing parseable.
 * NOTE: a plain-text summary in content[0].text is NOT the data; structuredContent is authoritative.
 */
export function toolResultData(params: unknown): unknown {
  const p = params as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | null;
  if (p?.structuredContent !== undefined && p?.structuredContent !== null) return p.structuredContent;
  const first = p?.content?.[0];
  if (first?.type === "text" && typeof first.text === "string") {
    try { return JSON.parse(first.text); } catch { /* not JSON; no data */ }
  }
  return {};
}
