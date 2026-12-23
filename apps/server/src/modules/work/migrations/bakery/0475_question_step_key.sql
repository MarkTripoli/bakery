alter table bakery.questions
  add column step_key text,
  add column harness_session_id uuid,
  add column answer_taken_at timestamptz,
  add constraint questions_harness_session_fk
    foreign key (harness_session_id)
    references bakery.agent_sessions (id) on delete set null;

create index questions_step_key_idx
  on bakery.questions (organization_id, run_id, step_key)
  where step_key is not null;

grant insert (step_key, harness_session_id) on bakery.questions to bakery_app;
grant update (answer_taken_at) on bakery.questions to bakery_app;
