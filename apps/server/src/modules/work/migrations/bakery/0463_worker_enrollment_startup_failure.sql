alter table bakery.worker_enrollments
  add column startup_failure_code text,
  add column startup_failure_path text,
  add column startup_failure_message text,
  add column startup_failure_fix_step text,
  add column startup_failure_reported_at timestamptz;

grant update (
    startup_failure_code, startup_failure_path, startup_failure_message,
    startup_failure_fix_step, startup_failure_reported_at
  )
  on bakery.worker_enrollments
  to bakery_app;
