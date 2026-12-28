import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { embed, toPgVector } from "../retrieval/embed";
import { splitIntoPassages, type ParsedDocument } from "../retrieval/passages";
import type { TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

// Size limits. A policy is a short list of rules; anything bigger is probably
// the wrong document, and every rule costs an embedding.
const MAX_CHARACTERS = 20_000;
const MAX_RULES = 100;

const inputSchema = z.object({
  document_id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "document_id must be 1 to 63 lowercase letters, digits and dashes, e.g. 'discounts' or 'cold-storage'.")
    .describe("A short id for the document, e.g. 'discounts', 'returns' or 'credit-terms'. Using an existing id replaces that document."),
  content: z
    .string()
    .min(1, "content is empty.")
    .max(MAX_CHARACTERS, `content is too large: at most ${MAX_CHARACTERS.toLocaleString("en-US")} characters. Split it into several documents.`)
    .describe('The whole document as text: a title line such as "# Discounts", optional lines such as the owner, then one numbered rule per line ("1. ...", "2. ..."). Each rule becomes one searchable passage, cited by its line number.'),
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  document_id: z.string(),
  title: z.string(),
  version: z.number(),
  replaced: z.boolean(),
  passages: z.number(),
});

// Insert or bump the document's version; xmax <> 0 means the row already
// existed (it was updated, not inserted), i.e. this replaced a previous version.
const UPSERT_DOCUMENT = `
  insert into policy_documents (org_id, document_id, title, updated_by)
  values ($1, $2, $3, $4)
  on conflict (org_id, document_id)
  do update set title = excluded.title, version = policy_documents.version + 1, updated_at = now(), updated_by = excluded.updated_by
  returning version, (xmax <> 0) as replaced`;

const DELETE_OLD_PASSAGES = `delete from policy_passages p where p.org_id = $1 and p.document_id = $2`;

// All the new passages in one statement, from parallel arrays.
const INSERT_PASSAGES = `
  insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
  select $1, $2, t.line, t.content, t.embedding::vector, $6
  from unnest($3::int[], $4::text[], $5::text[]) as t(line, content, embedding)`;

export function registerAddPolicyDocument(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a sales policy document (admins only)",
      description:
        "Add a sales policy document to the signed-in company, or replace the current version of one with the same document_id, so search_sales_policy can find and cite its rules. The content is a title line ('# Discounts') and one numbered rule per line; each rule becomes one passage. Replacing removes every rule of the previous version. Only company admins may use this. Before calling, show the user the document_id and the rules and confirm, especially when it replaces an existing document.",
      inputSchema,
      outputSchema,
      // Replaces the previous version (destructive), and each call makes a new version (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    withErrorHandling(
      "add_policy_document",
      async ({ document_id, content }: Input) => {
        // Checked before anything is embedded, so a member's call costs nothing.
        const refused = adminOnly(tenant, "add or replace policy documents");
        if (refused) return refused;

        let doc: ParsedDocument;
        try {
          doc = splitIntoPassages(content);
        } catch (error) {
          return toolError(`${(error as Error).message} Nothing was saved.`);
        }
        if (doc.passages.length > MAX_RULES) {
          return toolError(`The document has ${doc.passages.length} rules; the limit is ${MAX_RULES}. Split it into several documents. Nothing was saved.`);
        }

        // Embed first, outside the transaction: a slow or failed model call never holds a database transaction open.
        const { model, vectors } = await embed(env, doc.passages.map((p) => p.content));

        // One transaction: the new version is complete, or nothing changed.
        const saved = await forTenant({ tenant, databaseUrl }, async (db) => {
          const { rows } = await db.query<{ version: number; replaced: boolean }>(UPSERT_DOCUMENT, [tenant.orgId, document_id, doc.title, tenant.userId]);
          await db.query(DELETE_OLD_PASSAGES, [tenant.orgId, document_id]);
          await db.query(INSERT_PASSAGES, [
            tenant.orgId,
            document_id,
            doc.passages.map((p) => p.line),
            doc.passages.map((p) => p.content),
            vectors.map(toPgVector),
            model,
          ]);
          return rows[0]!;
        });

        console.log(JSON.stringify({ event: "policy_document_saved", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, document_id, version: saved.version, replaced: saved.replaced, passages: doc.passages.length, model }));
        const result = { document_id, title: doc.title, version: saved.version, replaced: saved.replaced, passages: doc.passages.length };
        const text = `${saved.replaced ? "Replaced" : "Added"} "${doc.title}" (${document_id}) for ${tenant.orgName}: version ${saved.version}, ${doc.passages.length} rules, now searchable with search_sales_policy.`;
        return { content: [{ type: "text", text }], structuredContent: result };
      },
      { writes: true, tenant, checkWith: "search_sales_policy" },
    ),
  );
}
