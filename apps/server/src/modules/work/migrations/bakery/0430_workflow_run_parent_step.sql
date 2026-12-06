alter table bakery.workflow_runs
  add column parent_step_id uuid;

alter table bakery.workflow_runs
  add constraint workflow_runs_parent_step_fk
    foreign key (organization_id, parent_step_id)
    references bakery.run_steps (organization_id, id)
    on delete set null (parent_step_id);

create index workflow_runs_parent_step_idx
  on bakery.workflow_runs (organization_id, parent_step_id)
  where parent_step_id is not null;

grant update (parent_step_id) on bakery.workflow_runs to bakery_app;
