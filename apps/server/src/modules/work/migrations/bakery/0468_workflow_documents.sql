create table bakery.workflow_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  run_id uuid not null,
  step_key text not null,
  iteration integer not null,
  title text not null check (char_length(title) between 1 and 200),
  format text not null check (format in ('markdown', 'text')),
  content text not null,
  byte_count integer not null check (byte_count between 1 and 262144),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  constraint workflow_documents_step_unique unique (run_id, step_key, iteration),
  constraint workflow_documents_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade
);

create index workflow_documents_run_idx
  on bakery.workflow_documents (organization_id, run_id);

grant select, insert on bakery.workflow_documents to bakery_app;
