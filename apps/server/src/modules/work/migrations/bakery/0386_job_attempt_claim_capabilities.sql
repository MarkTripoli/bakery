alter table bakery.job_attempts
  add column claim_capabilities jsonb not null default '[]'::jsonb;

grant insert (claim_capabilities) on bakery.job_attempts to bakery_app;
