create table bakery.account_switching_decisions (
  id uuid primary key,
  organization_id uuid not null
    references bakery.organizations (id) on delete cascade,
  run_id uuid not null,
  run_step_id uuid not null,
  job_id uuid not null,
  attempt_id uuid not null,
  task_id uuid,
  pipeline text,
  decision jsonb not null,
  target_route_id uuid,
  route_continuation_id uuid,
  refused_reason text,
  created_at timestamptz not null default now(),
  unique (organization_id, attempt_id),
  constraint account_switching_decisions_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id)
    on delete cascade
);

create index account_switching_decisions_run_idx
  on bakery.account_switching_decisions (organization_id, run_id, created_at);

grant select, insert on bakery.account_switching_decisions to bakery_app;
