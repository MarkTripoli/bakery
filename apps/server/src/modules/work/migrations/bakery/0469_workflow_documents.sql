create table bakery.workflow_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  run_id uuid not null,
  step_key text not null,
  iteration integer not null,
  title text not null,
  format text not null,
  content text not null,
  byte_count integer not null,
  sha256 text not null,
  created_at timestamptz not null default now(),
  constraint workflow_documents_step_unique unique (run_id, step_key, iteration),
  constraint workflow_documents_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade
);

create index workflow_documents_run_idx
  on bakery.workflow_documents (organization_id, run_id);

grant select, insert on bakery.workflow_documents to bakery_app;
