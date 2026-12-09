/// <reference types="vite/client" />
import { withDb } from "../../src/db/client";
import { splitIntoPassages } from "../../src/retrieval/passages";
import { TEST_EMBEDDER_MODEL, testEmbed } from "../../src/retrieval/test-embedder";
import { toPgVector } from "../../src/retrieval/vectors";

// Loads policies and product descriptions into a test company, embedded with
// the test embedder, the way `npm run embed -- <id> --policies=<set> --test`
// would. Runs as the OWNER role, like the other test setup.

const files = import.meta.glob("../../data/policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const productDescriptions = import.meta.glob("../../data/products.json", { import: "default", eager: true })["../../data/products.json"] as Record<string, string>;

/** The policy documents of one shipped set (a or b): document id -> text. */
export function policySet(set: "a" | "b"): Record<string, string> {
  const prefix = `../../data/policies/${set}/`;
  return Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith(prefix)).map(([f, text]) => [f.slice(prefix.length, -".md".length), text]));
}

/** Stores documents (id -> text) for `orgId`, one passage per rule, and describes its products. */
export function loadPolicies(ownerUrl: string, orgId: string, documents: Record<string, string>, options: { products?: boolean } = {}): Promise<void> {
  return withDb(ownerUrl, async (db) => {
    for (const [documentId, text] of Object.entries(documents)) {
      const { title, passages } = splitIntoPassages(text);
      await db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, $2, $3, 'test')", [orgId, documentId, title]);
      for (const p of passages) {
        await db.query(
          "insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, $2, $3, $4, $5::vector, $6)",
          [orgId, documentId, p.line, p.content, toPgVector(testEmbed(p.content)), TEST_EMBEDDER_MODEL],
        );
      }
    }
    if (options.products) {
      for (const [name, description] of Object.entries(productDescriptions)) {
        if (name.startsWith("_")) continue;
        await db.query(
          "update products set description = $3, description_embedding = $4::vector, description_embedding_model = $5 where org_id = $1 and name = $2",
          [orgId, name, description, toPgVector(testEmbed(description)), TEST_EMBEDDER_MODEL],
        );
      }
    }
  });
}
