alter table bakery.questions
  add column harness_session_id text,
  add column reply_taken_at timestamptz;

create index questions_step_question_idx
  on bakery.questions (organization_id, run_id, step_key, created_at, id)
  where kind = 'question' and step_key is not null;

grant insert (harness_session_id) on bakery.questions to bakery_app;
grant update (reply_taken_at) on bakery.questions to bakery_app;
