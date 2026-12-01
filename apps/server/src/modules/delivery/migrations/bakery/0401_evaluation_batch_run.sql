-- Issue #427 slice S2a: running an evaluation batch admits one offline kernel
-- run, and the batch keeps its id so every later run of the batch reuses it.
alter table bakery.evaluation_batches
  add column run_id uuid,
  add constraint evaluation_batches_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete restrict,
  add constraint evaluation_batches_run_unique
    unique (run_id);

grant update (run_id) on bakery.evaluation_batches to bakery_app;
