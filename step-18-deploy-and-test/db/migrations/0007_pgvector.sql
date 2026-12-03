-- Search by meaning: pgvector, under the exact same row-level security
-- as every other table (book lesson 19.8). A passage's embedding and its
-- company's own passages never cross a transaction boundary that
-- doesn't have app.tenant_id set - the same forTenant() every tool
-- already goes through, never a new code path.

create extension if not exists vector;

-- One row per uploaded document version. Replacing a document (see
-- add_policy_document) bumps version and deletes the old version's
-- passages in the same transaction - old passages never linger to be
-- cited after a document has moved on.
create table policy_documents (
  org_id text not null,
  document_id bigint generated always as identity,
  name text not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  primary key (org_id, document_id),
  unique (org_id, name)
);

-- One row per rule, not per document - that's what "cite the document
-- and line" in the step's tools actually means: this is the row a
-- citation points at. 1024 columns because bge-m3 (the model this
-- course always embeds and searches with) is a 1024-dimension model;
-- a vector of any other length is rejected by the column type itself,
-- which is the whole point of fixing it here instead of leaving it to
-- application code to get right every time.
create table policy_passages (
  org_id text not null,
  passage_id bigint generated always as identity,
  document_id bigint not null,
  line integer not null,
  content text not null,
  embedding vector(1024) not null,
  primary key (org_id, passage_id),
  foreign key (org_id, document_id) references policy_documents (org_id, document_id)
);

alter table policy_documents enable row level security;
alter table policy_documents force row level security;
create policy tenant_isolation on policy_documents
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table policy_passages enable row level security;
alter table policy_passages force row level security;
create policy tenant_isolation on policy_passages
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- find_products searches by meaning too - a product's catalog
-- description, not its name, is what "something for keeping vaccines
-- cold" actually matches against.
alter table products add column description text;
alter table products add column description_embedding vector(1024);
