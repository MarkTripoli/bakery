alter table bakery.job_attempts
  add column renewal_deadline_count integer not null default 0,
  add column last_renewal_deadline_at timestamptz;

grant update (renewal_deadline_count, last_renewal_deadline_at)
  on bakery.job_attempts to bakery_app;

create index job_attempts_renewal_deadlines_idx
  on bakery.job_attempts (organization_id, worker_host_id, last_renewal_deadline_at)
  where renewal_deadline_count > 0;
