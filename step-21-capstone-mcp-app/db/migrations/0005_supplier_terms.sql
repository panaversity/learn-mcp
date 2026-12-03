-- Supplier terms and return rules, searchable by meaning - the same
-- document/passage split as the sales server's policy search (step
-- 8), kept under its own name here since "supplier terms" is what
-- this product actually calls it.
create table supplier_term_documents (
  org_id text not null,
  document_id uuid not null default gen_random_uuid(),
  name text not null,
  version integer not null default 1,
  primary key (org_id, document_id),
  unique (org_id, name)
);

create table supplier_term_passages (
  org_id text not null,
  document_id uuid not null,
  line integer not null,
  content text not null,
  embedding vector(1024) not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references supplier_term_documents (org_id, document_id)
);

create index supplier_term_passages_embedding_idx
  on supplier_term_passages using hnsw (embedding vector_cosine_ops);

alter table supplier_term_documents enable row level security;
alter table supplier_term_documents force row level security;
create policy tenant_isolation on supplier_term_documents
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table supplier_term_passages enable row level security;
alter table supplier_term_passages force row level security;
create policy tenant_isolation on supplier_term_passages
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
