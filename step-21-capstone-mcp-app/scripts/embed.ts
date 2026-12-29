import { pathToFileURL } from "node:url";
import { forTenant } from "../src/postgres.ts";
import { embedTexts, toVectorLiteral } from "../src/embedding.ts";
import { buildSeedPassages } from "../src/seed-documents.ts";

const databaseUrl = process.env.DATABASE_URL ?? process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
if (!databaseUrl) {
  throw new Error("Set DATABASE_URL (or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) in the environment.");
}
const orgIds = (process.env.ORG_IDS ?? "stockroom-demo-a,stockroom-demo-b").split(",").map((s) => s.trim()).filter((s) => s.length > 0);

const embedOptions = {
  apiToken: process.env.WORKERS_AI_API_TOKEN,
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID
};

async function runOrg(orgId: string, connectionString: string): Promise<{ passages: number; products: number; suppliers: number }> {
  const passages = buildSeedPassages().filter((p) => p.orgId === orgId);
  const passageVectors = await embedTexts(passages.map((p) => p.content), embedOptions);
  let productCount = 0;
  let supplierCount = 0;
  await forTenant({ orgId }, connectionString, async (client) => {
    for (let i = 0; i < passages.length; i++) {
      const p = passages[i];
      await client.query(
        `INSERT INTO public.supplier_passages (org_id, passage_id, supplier_id, passage_kind, document_id, document_title, line_start, line_end, content, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (org_id, passage_id) DO UPDATE SET content=EXCLUDED.content, embedding=EXCLUDED.embedding, passage_kind=EXCLUDED.passage_kind, document_title=EXCLUDED.document_title, line_start=EXCLUDED.line_start, line_end=EXCLUDED.line_end`,
        [p.orgId, p.passageId, p.supplierId, p.passageKind, p.documentId, p.documentTitle, p.lineStart, p.lineEnd, p.content, toVectorLiteral(passageVectors[i])]
      );
    }
    const products = await client.query("SELECT product_id, description FROM public.products WHERE org_id = $1", [orgId]);
    const productRows = (products.rows ?? []).filter((row) => typeof (row as { description?: unknown }).description === "string" && ((row as { description: string }).description ?? "").trim() !== "");
    const productTexts = productRows.map((row) => (row as { description: string }).description);
    const productVectors = await embedTexts(productTexts, embedOptions);
    for (let i = 0; i < productRows.length; i++) {
      await client.query(
        "UPDATE public.products SET description_embedding = $1::vector WHERE org_id = $2 AND product_id = $3",
        [toVectorLiteral(productVectors[i]), orgId, (productRows[i] as { product_id: string }).product_id]
      );
    }
    productCount = productRows.length;
    const suppliers = await client.query("SELECT supplier_id, notes FROM public.suppliers WHERE org_id = $1 AND notes IS NOT NULL AND notes <> ''", [orgId]);
    const supplierRows = (suppliers.rows ?? []).filter((row) => typeof (row as { notes?: unknown }).notes === "string" && ((row as { notes: string }).notes ?? "").trim() !== "");
    const supplierTexts = supplierRows.map((row) => (row as { notes: string }).notes);
    const supplierVectors = await embedTexts(supplierTexts, embedOptions);
    for (let i = 0; i < supplierRows.length; i++) {
      await client.query(
        "UPDATE public.suppliers SET notes_embedding = $1::vector WHERE org_id = $2 AND supplier_id = $3",
        [toVectorLiteral(supplierVectors[i]), orgId, (supplierRows[i] as { supplier_id: string }).supplier_id]
      );
    }
    supplierCount = supplierRows.length;
  });
  return { passages: passages.length, products: productCount, suppliers: supplierCount };
}

async function main(): Promise<void> {
  for (const orgId of orgIds) {
    const counts = await runOrg(orgId, databaseUrl as string);
    console.log(`[embed] ${orgId}: ${counts.passages} passages, ${counts.products} products, ${counts.suppliers} suppliers`);
  }
  console.log("[embed] done");
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
if (isMain) {
  main().catch((error) => {
    console.error("embed script failed:", error instanceof Error ? error.message : "UnknownError");
    process.exitCode = 1;
  });
}
