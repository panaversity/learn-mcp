// Splitting a policy document into passages: one per numbered rule (book
// lesson 19.13). Shared by the Worker (add_policy_document) and
// scripts/embed.mjs, so it imports nothing.

export type Passage = {
  /** The rule's line number in the document, counting the title and blank lines, as a person would see it in an editor. */
  line: number;
  /** The rule's text, with its number ("3. A sales rep may ..."). */
  content: string;
};

export type ParsedDocument = { title: string; passages: Passage[] };

// A numbered rule: "1. ", "12) ".
const RULE = /^\s*\d{1,3}[.)]\s+\S/;
const TITLE = /^#\s+(.+?)\s*#*\s*$/;

/** The longest rule we store. A longer one is split by its author, not silently cut. */
export const MAX_RULE_LENGTH = 2000;

/**
 * Reads a document written as a "# Title" line followed by numbered rules.
 * Every other line (the owner line, blank lines, notes) is kept out of the
 * passages but still counts toward line numbers, so a citation's line is the
 * line a person sees when they open the file.
 *
 * Throws a clear error, rather than storing something odd, when there is no
 * title, no rule, or a rule is too long.
 */
export function splitIntoPassages(text: string): ParsedDocument {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const titleLine = lines.find((l) => TITLE.test(l));
  if (!titleLine) throw new Error('The document needs a title line, such as "# Discounts", before its rules.');
  const passages: Passage[] = [];
  lines.forEach((raw, i) => {
    if (!RULE.test(raw)) return;
    const content = raw.trim().replace(/\s+/g, " ");
    if (content.length > MAX_RULE_LENGTH) {
      throw new Error(`Rule on line ${i + 1} is ${content.length} characters; split it into rules of at most ${MAX_RULE_LENGTH}.`);
    }
    passages.push({ line: i + 1, content });
  });
  if (passages.length === 0) throw new Error('The document has no numbered rules. Write each rule on its own line, starting "1. ", "2. ", and so on.');
  return { title: TITLE.exec(titleLine)![1]!, passages };
}
