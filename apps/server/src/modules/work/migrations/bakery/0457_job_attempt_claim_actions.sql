alter table bakery.job_attempts
  add column claim_actions jsonb;

grant insert (claim_actions) on bakery.job_attempts to bakery_app;
