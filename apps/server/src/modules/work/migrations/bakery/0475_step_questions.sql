alter table bakery.questions
  add column step_key text,
  add column harness_session_id text;

create index questions_run_step_idx
  on bakery.questions (organization_id, run_id, step_key, created_at desc)
  where step_key is not null;

grant insert (step_key, harness_session_id) on bakery.questions to bakery_app;
