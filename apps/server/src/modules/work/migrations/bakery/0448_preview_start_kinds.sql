alter table bakery.preview_starts
  add column kind text not null default 'web',
  add column step text,
  add column device text;

drop index bakery.preview_starts_live_task_idx;

create unique index preview_starts_live_task_kind_idx
  on bakery.preview_starts (organization_id, task_id, kind)
  where status in ('queued', 'starting', 'ready');

create unique index preview_starts_live_simulator_machine_idx
  on bakery.preview_starts (organization_id, worker_host_id)
  where kind = 'simulator' and status in ('queued', 'starting', 'ready');

create index preview_starts_task_kind_created_idx
  on bakery.preview_starts (organization_id, task_id, kind, created_at desc, id desc);

grant update (step, device) on bakery.preview_starts to bakery_app;
