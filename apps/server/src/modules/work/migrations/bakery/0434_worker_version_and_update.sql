alter table bakery.worker_hosts
  add column worker_version text,
  add column worker_update_state text,
  add column worker_update_target text,
  add column worker_update_detail text,
  add column worker_update_reason text,
  add column worker_update_at timestamptz;

alter table bakery.worker_hosts
  add constraint worker_hosts_worker_version_length
    check (worker_version is null or char_length(worker_version) <= 64),
  add constraint worker_hosts_worker_update_state_known
    check (worker_update_state is null or worker_update_state in (
      'current', 'waiting_for_idle', 'downloading', 'restarting',
      'failed', 'rolled_back', 'key_changed', 'needs_relink'
    )),
  add constraint worker_hosts_worker_update_target_length
    check (worker_update_target is null or char_length(worker_update_target) <= 64),
  add constraint worker_hosts_worker_update_detail_length
    check (worker_update_detail is null or char_length(worker_update_detail) <= 200),
  add constraint worker_hosts_worker_update_reason_known
    check (worker_update_reason is null or worker_update_reason in (
      'integrity', 'start_failed'
    ));

grant update (
    worker_version, worker_update_state, worker_update_target,
    worker_update_detail, worker_update_reason, worker_update_at
  )
  on bakery.worker_hosts
  to bakery_app;
