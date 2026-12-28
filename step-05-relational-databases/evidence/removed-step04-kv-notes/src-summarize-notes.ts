import { type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Step 03 adds one MCP *Prompt*. A prompt is a reusable message template a
// PERSON picks (not a tool the model calls); it has no side effects.

/** Registered prompt name. */
export const SUMMARIZE_NOTES_PROMPT_NAME = "summarize_notes" as const;

/**
 * `summarize_notes` arguments. MCP prompt arguments are STRING-only; the only
 * argument is an OPTIONAL `tag`. Omit it to summarize all notes; provide it to
 * restrict the summary to notes carrying that tag. No other fields are accepted.
 */
export const SummarizeNotesArgs = z
  .object({
    tag: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .optional()
      .describe("Optional tag. When set, summarize only notes that carry this tag."),
  })
  .strict();

export type SummarizeNotesArgs = z.infer<typeof SummarizeNotesArgs>;

/** Build the user message instructing the model how to gather and summarize notes. */
export function summarizeNotesMessage(tag?: string): string {
  const scope = tag
    ? `Summarize my Stockroom account notes tagged "${tag}".`
    : "Summarize my Stockroom account notes.";
  const filter = tag
    ? `Only include notes that carry the tag "${tag}".`
    : "Include all relevant notes.";
  return [
    scope,
    "",
    "Gather the notes first using the available notes tools and resources:",
    tag
      ? `- call list_notes and filter for notes whose tags include "${tag}";`
      : "- call list_notes to find note_id values;",
    "- call get_note for any note you need in full;",
    "- read the note resource at note://{id} (the note's text) for full context;",
    filter,
    "",
    "Then produce a concise, accurate summary: key points, decisions, and any open follow-ups.",
    "Cite each point back to the note it came from (title or note://{id}).",
    "If there are no matching notes, say so plainly. Do not invent notes.",
  ].join("\n");
}

/** Register the `summarize_notes` prompt (`prompts/list` + `prompts/get`). */
export function registerSummarizeNotesPrompt(server: McpServer): void {
  server.registerPrompt(
    SUMMARIZE_NOTES_PROMPT_NAME,
    {
      title: "Summarize notes",
      description:
        "Produce a concise summary of Stockroom account notes using the notes tools and note://{id} resources. Optional `tag` restricts the summary to notes carrying that tag. No side effects.",
      argsSchema: SummarizeNotesArgs,
    },
    (args) => ({
      messages: [
        {
          role: "user",
          content: { type: "text", text: summarizeNotesMessage(args.tag) },
        },
      ],
    }),
  );
}
