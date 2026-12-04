/**
 * Step 08: splitting a document into passages.
 *
 * A whole document makes a bad search result: it is too long for a citation and
 * its embedding averages several unrelated rules together, so a question about
 * returns lands near a passage that is mostly about discounts. So a document is
 * split into **one passage per rule**, and each passage keeps the number of the
 * rule it came from. That number is the citation a person can check.
 *
 * A rule is a numbered line ("1. ...") or a bullet ("- ..."). A wrapped line
 * that does not start a new rule continues the rule above it, which is how a
 * long sentence stays with its rule instead of becoming a passage of its own.
 */

export type Passage = {
  /** The rule's number inside its document, 1-based. This is the citation. */
  line: number;
  content: string;
};

const RULE_START = /^(?:\d+[.)]|[-*\u2022])\s+/;

export function splitIntoPassages(text: string): Passage[] {
  const passages: Passage[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    if (passages.length === 0 || RULE_START.test(line)) {
      passages.push({
        line: passages.length + 1,
        content: line.replace(RULE_START, "").trim(),
      });
      continue;
    }

    // No rule marker: this is the continuation of the rule above.
    const last = passages[passages.length - 1]!;
    last.content = `${last.content} ${line}`;
  }

  return passages;
}
