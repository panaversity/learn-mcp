// Loads this step's two demo companies' sales policies, one passage per
// line, embedded with the real bge-m3 model. Run once from your own
// machine:
//
//   npm run embed
//
// Safe to re-run: each company's document is replaced in one
// transaction (old passages deleted, new ones inserted), never left
// half-updated.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { embedWithWorkersAi } from "./ai-embed";
import { splitIntoPassages } from "../src/retrieval";

if (existsSync(".dev.vars")) {
  process.loadEnvFile(".dev.vars");
}

const databaseUrl = process.env.DATABASE_URL;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
if (!databaseUrl || !accountId || !apiToken) {
  console.error(
    "DATABASE_URL, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must all be set in .dev.vars.",
  );
  process.exit(1);
}

// Two fixed demo companies, not real signed-in accounts - the same
// pattern as sales.ts's DEMO_ORG_ID, so the eval question set
// (evals/retrieval.json) has a stable company and document/line to
// check against. A real company's own policies go through
// add_policy_document instead, interactively.
const COMPANIES: Array<{ orgId: string; documentName: string; file: string }> = [
  { orgId: "demo-company", documentName: "Sales Policy", file: "demo-company.txt" },
  { orgId: "demo-company-b", documentName: "Sales Policy", file: "demo-company-b.txt" },
];

async function loadDocument(client: Client, orgId: string, documentName: string, lines: string[]) {
  // Runs as neondb_owner (DATABASE_URL), which bypasses row-level
  // security entirely - same as every other admin script in db/ - so
  // every query here filters by org_id explicitly, rather than relying
  // on a tenant setting RLS would ignore for this role anyway.
  await client.query("begin");
  try {
    const existing = await client.query<{ document_id: string; version: number }>(
      "select document_id, version from policy_documents where org_id = $1 and name = $2",
      [orgId, documentName],
    );
    let documentId: string;
    if (existing.rows[0]) {
      documentId = existing.rows[0].document_id;
      await client.query("delete from policy_passages where org_id = $1 and document_id = $2", [
        orgId,
        documentId,
      ]);
      await client.query("update policy_documents set version = version + 1 where org_id = $1 and document_id = $2", [
        orgId,
        documentId,
      ]);
    } else {
      const inserted = await client.query<{ document_id: string }>(
        "insert into policy_documents (org_id, name) values ($1, $2) returning document_id",
        [orgId, documentName],
      );
      documentId = inserted.rows[0]!.document_id;
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const embedding = await embedWithWorkersAi(accountId!, apiToken!, line);
      await client.query(
        "insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5)",
        [orgId, documentId, i + 1, line, `[${embedding.join(",")}]`],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

// find_products searches these, not the product name - demo-company-b
// has no products of its own (it exists only to compare sales
// policies), so there's nothing to embed for it here.
const DEMO_COMPANY_ORG_ID = "demo-company";
const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "Desk Lamp": "An adjustable LED desk lamp with three brightness settings, good for reading and video calls.",
  "Notebook Pack": "A pack of five lined notebooks for note-taking and journaling.",
  "Standing Desk": "A height-adjustable standing desk that converts between sitting and standing positions.",
  "USB Cable": "A USB-C charging and data cable for laptops and phones.",
};

async function embedProductDescriptions(client: Client) {
  for (const [name, description] of Object.entries(PRODUCT_DESCRIPTIONS)) {
    const embedding = await embedWithWorkersAi(accountId!, apiToken!, description);
    const result = await client.query(
      "update products set description = $1, description_embedding = $2 where org_id = $3 and name = $4",
      [description, `[${embedding.join(",")}]`, DEMO_COMPANY_ORG_ID, name],
    );
    if (result.rowCount === 0) {
      console.warn(`  no product named "${name}" in ${DEMO_COMPANY_ORG_ID} - skipped.`);
    }
  }
}

async function main() {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const company of COMPANIES) {
      const text = readFileSync(join(import.meta.dirname, "policies", company.file), "utf8");
      const lines = splitIntoPassages(text);
      console.log(`Embedding ${lines.length} passages for ${company.orgId} (${company.documentName})...`);
      await loadDocument(client, company.orgId, company.documentName, lines);
      console.log(`  done.`);
    }

    console.log(`Embedding product descriptions for ${DEMO_COMPANY_ORG_ID}...`);
    await embedProductDescriptions(client);
    console.log("  done.");

    console.log("Done.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
