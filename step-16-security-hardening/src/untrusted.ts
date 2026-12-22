/**
 * Mark text that came from outside the server (database rows, CSV cells,
 * event payloads, user display names) before putting it in a tool result.
 *
 * This is a label for the model, not a sandbox. The real defence is that no
 * code path turns stored text into a tool call, a tool name or SQL: it is
 * bound as a query parameter, compared as a value, or rendered as text.
 */
export function untrusted(source: string, text: string): string {
  const label = source.replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 40) || "external";
  // The payload is data: keep a crafted closing tag from ending the envelope early.
  const data = text.replace(/<\/untrusted_data/gi, "<\\/untrusted_data");
  return `<untrusted_data source="${label}">\n${data}\n</untrusted_data>`;
}
