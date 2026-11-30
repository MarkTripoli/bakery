alter table bakery.memory_revisions
  add column suggested_by_run_step_id uuid,
  add constraint memory_revisions_suggested_by_run_step_fk
    foreign key (organization_id, suggested_by_run_step_id)
    references bakery.run_steps (organization_id, id)
    on delete set null (suggested_by_run_step_id);

create index memory_revisions_suggested_by_run_step_idx
  on bakery.memory_revisions (organization_id, suggested_by_run_step_id)
  where suggested_by_run_step_id is not null;

alter table bakery.memory_entries
  add column approved_by uuid,
  add column approved_at timestamptz,
  add constraint memory_entries_approval_pair
    check ((approved_by is null) = (approved_at is null));
