create sequence bakery.run_seat_turn;

alter table bakery.workflow_runs
  add column seat_wait jsonb,
  add column seat_turn bigint;

alter sequence bakery.run_seat_turn owned by bakery.workflow_runs.seat_turn;

grant usage on sequence bakery.run_seat_turn to bakery_app;

grant update (seat_wait, seat_turn) on bakery.workflow_runs to bakery_app;

create index workflow_runs_seat_turn_idx
  on bakery.workflow_runs (organization_id, workflow_version_id, seat_turn)
  where seat_turn is not null;
