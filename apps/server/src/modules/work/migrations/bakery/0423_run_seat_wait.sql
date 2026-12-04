-- A run whose next team visit would exceed its seat's capacity waits in
-- waiting_capacity (chapter 25 section 4, one-engine guards). The seat it waits
-- for is data on the run so the run page can name it; null means the run is not
-- parked on a seat, which is every existing run.
alter table bakery.workflow_runs
  add column seat_wait jsonb;

comment on column bakery.workflow_runs.seat_wait is
  'Seat a waiting_capacity run waits for: {stepKey, seat, capacity}. Set when the run is parked, cleared when it is woken.';

create index workflow_runs_seat_wait_idx
  on bakery.workflow_runs (organization_id, workflow_version_id, updated_at, id)
  where status = 'waiting_capacity';
