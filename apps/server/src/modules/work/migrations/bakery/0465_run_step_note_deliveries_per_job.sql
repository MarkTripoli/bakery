alter table bakery.run_step_note_deliveries
  drop constraint run_step_note_deliveries_note_unique;

alter table bakery.run_step_note_deliveries
  add constraint run_step_note_deliveries_note_job_unique
    unique (organization_id, note_id, job_id);

create index run_step_note_deliveries_note_idx
  on bakery.run_step_note_deliveries (organization_id, note_id);
