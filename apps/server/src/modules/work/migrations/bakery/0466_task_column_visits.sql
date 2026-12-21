create table bakery.task_column_visits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  task_id uuid not null,
  from_status text not null,
  to_status text not null,
  run_id uuid,
  visited_at timestamptz not null default now(),
  constraint task_column_visits_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade,
  constraint task_column_visits_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade
);

create index task_column_visits_task_idx
  on bakery.task_column_visits (organization_id, task_id, visited_at);

create index task_column_visits_run_idx
  on bakery.task_column_visits (organization_id, run_id)
  where run_id is not null;

grant select, insert on bakery.task_column_visits to bakery_app;
