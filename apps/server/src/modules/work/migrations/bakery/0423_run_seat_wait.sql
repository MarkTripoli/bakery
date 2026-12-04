alter table bakery.workflow_runs
  add column seat_wait jsonb;

grant update (seat_wait) on bakery.workflow_runs to bakery_app;

create index workflow_runs_seat_wait_idx
  on bakery.workflow_runs (organization_id, workflow_version_id, updated_at, id)
  where status = 'waiting_capacity';
