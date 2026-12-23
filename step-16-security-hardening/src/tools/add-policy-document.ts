import { env } from "cloudflare:workers";
import { needs, SCOPE } from "../auth/scopes";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { embed, toPgVector } from "../retrieval/embed";
import { splitIntoPassages, type ParsedDocument } from "../retrieval/passages";
import { confirmationInput, splitConfirmation, type Confirmations } from "../security/confirmations";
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
  // Step 16: the two-call confirmation fields, used only when replacing (src/security/confirmations.ts).
  ...confirmationInput,
});
type Input = z.infer<typeof inputSchema>;

// Step 16: the document this call would replace, if any, so the user can be told what they lose.
const CURRENT_DOCUMENT = `
  select d.title, d.version, (select count(*)::int from policy_passages p where p.org_id = d.org_id and p.document_id = d.document_id) as rules
  from policy_documents d where d.org_id = $1 and d.document_id = $2`;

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

export function registerAddPolicyDocument(server: McpServer, databaseUrl: string, tenant: TenantContext, confirmations: Confirmations): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a sales policy document (admins only)",
      description:
        "Add a sales policy document to the signed-in company, or replace the current version of one with the same document_id, so search_sales_policy can find and cite its rules. The content is a title line ('# Discounts') and one numbered rule per line; each rule becomes one passage. Replacing removes every rule of the previous version. Only company admins may use this. Before calling, show the user the document_id and the rules. Replacing an existing document asks the user to confirm by typing its document_id; if this answers \"Confirmation needed\", follow its instructions.",
      inputSchema,
      outputSchema,
      // Replaces the previous version (destructive), and each call makes a new version (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling(
      "add_policy_document",
      async (input: Input, ctx?: ServerContext) => {
        const { args, answer } = splitConfirmation(input);
        const { document_id, content } = args;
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

        // Step 16 (SECURITY.md R2): replacing deletes every rule of the current
        // version, so the user confirms it. A new document needs no confirmation.
        const current = await forTenant({ tenant, databaseUrl }, async (db) => (await db.query<{ title: string; version: number; rules: number }>(CURRENT_DOCUMENT, [tenant.orgId, document_id])).rows[0], { readOnly: true });
        if (current) {
          const gate = await confirmations.confirm(ctx, {
            tool: "add_policy_document",
            args,
            summary: `This replaces "${current.title}" (${document_id}, version ${current.version}, ${current.rules} rules) with "${doc.title}" (${doc.passages.length} rules). Every rule of the current version is deleted.`,
            expect: document_id,
            expectLabel: `the document id, ${document_id}`,
            answer,
          });
          if (gate) return gate;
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
      { writes: true, scope: SCOPE.admin, tenant, checkWith: "search_sales_policy" },
    ),
  );
}
