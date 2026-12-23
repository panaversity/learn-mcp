-- 0009: search by meaning with pgvector (book lessons 19.13 to 19.16).
--
-- A policy document (discounts, returns, credit terms) is split into passages,
-- one per numbered rule, and each passage gets an embedding: 1,024 numbers from
-- bge-m3 on Workers AI, so that rules with a similar meaning get similar numbers.
-- A search embeds the question with the same model and returns the passages
-- whose embeddings point the closest way (cosine distance, `<=>`).
--
-- Everything stays in the same Neon database, under the same rules as every
-- other business row: the company first in every key, and forced row-level
-- security for stockroom_app. There is no separate vector database holding a
-- second copy of every company's documents.
--
-- The company and the embedding are on the SAME row (policy_passages), not in
-- a separate embeddings table joined back. With a vector index, a split layout
-- picks its nearest candidates from all companies first and filters after, so
-- a search can come back short with no error (book lesson 19.13).

-- pgvector is installed per database, so `npm run db:migrate:all` runs this on
-- every tenant database (shared and dedicated). Neon allows it on every plan.
create extension if not exists vector;

-- 0006 revoked EXECUTE on functions in public from everyone, and made that the
-- default for new functions. pgvector's operators (`<=>` and friends) are
-- functions the extension just created there, so the connector role needs
-- EXECUTE on them, and only on them: no other function of ours is granted.
do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_depend d on d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    join pg_extension e on e.oid = d.refobjid and e.extname = 'vector'
  loop
    execute format('grant execute on function %s to stockroom_app', fn);
  end loop;
end $$;

-- One row per policy document a company has loaded. Replacing a document
-- (npm run embed, or add_policy_document) bumps its version.
create table policy_documents (
  org_id      text        not null check (org_id <> ''),
  -- A short, stable id such as 'discounts' or 'returns' (lowercase, dashes).
  document_id text        not null check (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  title       text        not null check (length(trim(title)) between 1 and 200),
  version     integer     not null default 1 check (version >= 1),
  updated_at  timestamptz not null default now(),
  -- The user who loaded it (an id from the auth database), or 'script:embed'.
  updated_by  text,
  primary key (org_id, document_id)
);

-- One row per rule. `line` is the rule's line number in the document, counting
-- the title and blank lines, so a citation ("Discounts, line 7") points at the
-- exact line a person can open and check.
create table policy_passages (
  org_id          text         not null,
  document_id     text         not null,
  line            integer      not null check (line >= 1),
  content         text         not null check (length(trim(content)) between 1 and 2000),
  -- The column type must match the model: bge-m3 makes 1,024 numbers.
  -- Postgres refuses a vector of any other length.
  embedding       vector(1024) not null,
  -- Which model made the embedding. Embeddings from different models can't be
  -- compared, so a search only reads rows from the model it embeds with
  -- (the test embedder's rows never mix with bge-m3's).
  embedding_model text         not null check (embedding_model <> ''),
  primary key (org_id, document_id, line),
  -- A passage belongs to a document of the SAME company; replacing or removing
  -- the document removes its passages with it.
  foreign key (org_id, document_id) references policy_documents (org_id, document_id) on delete cascade
);

-- Products by meaning: what the product is for, and its embedding.
-- Nullable, because existing products have no description until `npm run embed`
-- writes one; find_products skips products without an embedding.
alter table products
  add column description                 text check (description is null or length(trim(description)) between 1 and 1000),
  add column description_embedding       vector(1024),
  add column description_embedding_model text,
  -- Both or neither: an embedding is useless without knowing its model.
  add constraint products_embedding_has_model
    check ((description_embedding is null) = (description_embedding_model is null));

-- Row-level security, exactly as in 0006: one permissive policy per table, for
-- stockroom_app only, comparing org_id with the company forTenant() set for
-- this transaction. No company set means no rows (fails closed).
alter table policy_documents enable row level security;
alter table policy_documents force  row level security;
create policy tenant_isolation on policy_documents for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table policy_passages  enable row level security;
alter table policy_passages  force  row level security;
create policy tenant_isolation on policy_passages for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The Worker reads passages to search, and add_policy_document replaces a
-- document (delete the old passages, insert the new ones) in one transaction.
-- products already has select/insert/update/delete from 0005. No TRUNCATE.
grant select, insert, update, delete on policy_documents, policy_passages to stockroom_app;
revoke truncate on policy_documents, policy_passages from current_user;
