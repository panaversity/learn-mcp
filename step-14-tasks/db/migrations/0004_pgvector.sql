-- Step 08: search by meaning, inside the same database and the same rules
--
-- Three things happen here:
--
-- 1. pgvector is enabled, and two tables hold the company's policy documents and
--    their passages. A passage is one rule, kept with the document and the rule
--    number so every answer can cite exactly where it came from. Its embedding is
--    `vector(1024)`, the size `@cf/baai/bge-m3` returns.
-- 2. Products get a description and an embedding of it, so the catalogue can be
--    searched by meaning too ("something to keep a room warm in winter").
-- 3. Both new tables get the same forced row-level security as every other
--    business table, so a search can only ever reach the signed-in company's
--    passages. There is no separate vector service with its own copy of the data
--    and its own rules to get wrong.

create extension if not exists vector;

-- --------------------------------------------------------
-- 1. Documents and their passages
-- --------------------------------------------------------
create table if not exists public.policy_documents (
  org_id text not null,
  document_id text not null,
  title text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table if not exists public.policy_passages (
  org_id text not null,
  document_id text not null,
  line_no integer not null check (line_no > 0),
  content text not null,
  embedding vector(1024) not null,
  primary key (org_id, document_id, line_no),
  foreign key (org_id, document_id)
    references public.policy_documents (org_id, document_id) on delete cascade
);

-- --------------------------------------------------------
-- 2. Products can be found by what they are for
-- --------------------------------------------------------
alter table public.products add column if not exists description text;
alter table public.products add column if not exists description_embedding vector(1024);

-- The sample catalogue needs a description before it can be embedded. The copy
-- inside the read-only demo schema gets one too, so a seeded company starts with
-- the same text.
alter table demo.products add column if not exists description text;

update public.products p
   set description = v.description
  from (values
    ('drill-1', 'A battery powered drill for driving screws and drilling holes in wood, metal and masonry; supplied with two batteries and a charger.'),
    ('bit-1', 'A hardened twist bit that fits the cordless drill, for drilling clean holes in wood and metal.'),
    ('blade-1', 'A replacement circular blade for cutting timber, plywood and plastic sheet.'),
    ('grinder-1', 'A hand held power tool with a spinning disc for cutting and grinding metal, and for stripping paint.'),
    ('mouse-1', 'A battery powered computer mouse that works without a cable, for office desks and laptops.'),
    ('hub-1', 'A small adapter that adds extra USB, HDMI and network ports to a laptop from one USB-C socket, for docking at a desk.'),
    ('keyboard-1', 'A sturdy office keyboard with real mechanical switches, for people who type all day.'),
    ('blender-1', 'A kitchen machine with a glass jug and sharp blades for mixing food, crushing ice and making smoothies.'),
    ('fan-1', 'A standing electric fan that moves air around a room to keep people cool in hot weather.'),
    ('heater-1', 'A portable electric heater that warms a small room or office in cold weather.'),
    ('purifier-1', 'A machine that filters dust, pollen and smoke out of the air in a room, for allergy sufferers and clean rooms.')
  ) as v(product_id, description)
 where p.org_id = 'demo' and p.product_id = v.product_id;

update demo.products d
   set description = p.description
  from public.products p
 where d.org_id = 'demo' and p.org_id = 'demo' and d.product_id = p.product_id;

-- --------------------------------------------------------
-- 3. Row-level security, exactly as in step 6
-- --------------------------------------------------------
alter table public.policy_documents enable row level security;
alter table public.policy_documents force row level security;
drop policy if exists tenant_isolation on public.policy_documents;
create policy tenant_isolation on public.policy_documents
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.policy_passages enable row level security;
alter table public.policy_passages force row level security;
drop policy if exists tenant_isolation on public.policy_passages;
create policy tenant_isolation on public.policy_passages
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- --------------------------------------------------------
-- 4. Grants and indexes
-- --------------------------------------------------------
grant select, insert, update, delete on public.policy_documents, public.policy_passages to public;
revoke truncate on public.policy_documents, public.policy_passages from public;

-- An HNSW index finds near neighbours without reading every passage. At a
-- handful of passages Postgres scans the table anyway; the index starts to matter
-- in the thousands. `vector_cosine_ops` matches the `<=>` distance the queries use,
-- so the index is only usable if the operator is the same.
create index if not exists policy_passages_embedding_idx
  on public.policy_passages using hnsw (embedding vector_cosine_ops);

create index if not exists products_description_embedding_idx
  on public.products using hnsw (description_embedding vector_cosine_ops);
