#!/usr/bin/env node
/**
 * Embed the sample policies and the catalogue descriptions for one company.
 *
 *   ORG_ID=org_xxx TIER=standard npm run embed
 *
 * This is the command-line twin of the `load_demo_policies` tool: the tool embeds
 * through the Worker's AI binding, this script embeds through the Workers AI REST
 * API. Both use the same model and the same 1,024 dimensions, which is the only
 * thing that matters: a passage and a question are only comparable when the same
 * model made both.
 *
 * The company is written to `app.tenant_id` for the session, so the forced
 * row-level security policies accept the rows this script inserts and nothing
 * else.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;

function readDevVars(name) {
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.trim().startsWith(`${name}=`));
  if (!line) return undefined;
  return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
}

const value = (name) => process.env[name] ?? readDevVars(name);

const connectionString = value("NEON_DATABASE_URL");
const accountId = value("CLOUDFLARE_ACCOUNT_ID");
const apiToken = value("CLOUDFLARE_API_TOKEN");
const orgId = process.env.ORG_ID;
const tier = process.env.TIER ?? "standard";

if (!connectionString) {
  console.error(
    "NEON_DATABASE_URL is not set. Put this step's Neon connection string (pooled) in .dev.vars, or export it.",
  );
  process.exit(1);
}
if (!orgId) {
  console.error(
    "ORG_ID is not set. Use the company id the tools report (for example ORG_ID=org_abc123 TIER=standard npm run embed).",
  );
  process.exit(1);
}
if (!accountId || !apiToken) {
  console.error(
    [
      "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are needed to call Workers AI from the command line.",
      "Easier alternative: sign in to the deployed server as a company admin and run the load_demo_policies tool,",
      "which embeds through the Worker's own AI binding and needs no token.",
    ].join("\n"),
  );
  process.exit(1);
}

/** One rule per line, mirroring src/passages.ts. */
function splitIntoPassages(text) {
  const RULE_START = /^(?:\d+[.)]|[-*\u2022])\s+/;
  const passages = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (passages.length === 0 || RULE_START.test(line)) {
      passages.push({ line: passages.length + 1, content: line.replace(RULE_START, "").trim() });
      continue;
    }
    passages[passages.length - 1].content += ` ${line}`;
  }
  return passages;
}

const toVectorLiteral = (embedding) =>
  `[${embedding.map((entry) => Number(entry.toFixed(6))).join(",")}]`;

async function embed(texts) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );

  const body = await response.json();
  if (!response.ok) {
    throw new Error(`Workers AI returned ${response.status}: ${JSON.stringify(body)}`);
  }

  const vectors = body?.result?.data ?? body?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(`Workers AI returned no usable vectors: ${JSON.stringify(body).slice(0, 300)}`);
  }
  for (const vector of vectors) {
    if (vector.length !== DIMENSIONS) {
      throw new Error(`Expected ${DIMENSIONS} dimensions, received ${vector.length}.`);
    }
  }
  return vectors;
}

const policies = JSON.parse(
  readFileSync(join(process.cwd(), "policies", "demo-policies.json"), "utf8"),
);

const limit = tier === "enterprise" ? "5%" : "10%";
const documents = policies.documents.map((document) => ({
  document_id: document.document_id,
  title: document.title,
  passages: splitIntoPassages(document.content.replaceAll("{{discount_limit}}", limit)),
}));

const pool = new Pool({ connectionString });
const client = await pool.connect();

try {
  await client.query("begin");
  // The company is set for this session, so the forced policies accept these rows.
  await client.query("select set_config('app.tenant_id', $1, false)", [orgId]);

  let passages = 0;
  for (const document of documents) {
    await client.query(
      `insert into public.policy_documents (org_id, document_id, title)
       values ($1, $2, $3)
       on conflict (org_id, document_id)
       do update set title = excluded.title, updated_at = now()`,
      [orgId, document.document_id, document.title],
    );
    await client.query(
      "delete from public.policy_passages where org_id = $1 and document_id = $2",
      [orgId, document.document_id],
    );

    const vectors = await embed(document.passages.map((passage) => passage.content));
    for (const [index, passage] of document.passages.entries()) {
      await client.query(
        `insert into public.policy_passages
           (org_id, document_id, line_no, content, embedding)
         values ($1, $2, $3, $4, $5::vector)`,
        [orgId, document.document_id, passage.line, passage.content, toVectorLiteral(vectors[index])],
      );
      passages += 1;
    }
  }

  const { rows: products } = await client.query(
    "select product_id, name from public.products where org_id = $1 order by name",
    [orgId],
  );

  let embeddedProducts = 0;
  for (const product of products) {
    const known = policies.product_descriptions.find((entry) => entry.name === product.name);
    if (!known) continue;

    const [vector] = await embed([`${known.name}: ${known.description}`]);
    await client.query(
      `update public.products
          set description = $3, description_embedding = $4::vector
        where org_id = $1 and product_id = $2`,
      [orgId, product.product_id, known.description, toVectorLiteral(vector)],
    );
    embeddedProducts += 1;
  }

  await client.query("commit");
  console.log(
    `Embedded ${passages} passages and ${embeddedProducts} product descriptions for ${orgId} (${tier}, discount limit ${limit}).`,
  );
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
