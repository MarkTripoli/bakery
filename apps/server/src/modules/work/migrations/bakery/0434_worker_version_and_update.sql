alter table bakery.worker_hosts
  add column worker_version text,
  add column worker_update_state text,
  add column worker_update_target text,
  add column worker_update_detail text,
  add column worker_update_reason text,
  add column worker_update_at timestamptz;

grant update (
    worker_version, worker_update_state, worker_update_target,
    worker_update_detail, worker_update_reason, worker_update_at
  )
  on bakery.worker_hosts
  to bakery_app;
