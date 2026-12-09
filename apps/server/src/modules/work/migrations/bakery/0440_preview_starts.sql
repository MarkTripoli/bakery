create table bakery.preview_starts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  task_id uuid not null,
  run_id uuid not null,
  repository_id uuid not null,
  worker_host_id uuid not null,
  job_id uuid not null,
  requested_by uuid not null,
  revision text not null,
  command text not null,
  port integer,
  status text not null default 'queued',
  failure_code text,
  failure_detail text,
  log_tail text not null default '',
  stop_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint preview_starts_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade,
  constraint preview_starts_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade,
  constraint preview_starts_repository_fk
    foreign key (organization_id, repository_id)
    references bakery.repositories (organization_id, id) on delete cascade,
  constraint preview_starts_host_fk
    foreign key (organization_id, worker_host_id)
    references bakery.worker_hosts (organization_id, id) on delete restrict,
  constraint preview_starts_job_fk
    foreign key (organization_id, job_id)
    references bakery.jobs (organization_id, id) on delete cascade,
  constraint preview_starts_requested_by_fk
    foreign key (requested_by) references bakery.principals (id),
  constraint preview_starts_job_unique unique (organization_id, job_id)
);

create unique index preview_starts_live_task_idx
  on bakery.preview_starts (organization_id, task_id)
  where status in ('queued', 'starting', 'ready');

create index preview_starts_task_created_idx
  on bakery.preview_starts (organization_id, task_id, created_at desc, id desc);

grant select, insert on bakery.preview_starts to bakery_app;
grant update (port, status, failure_code, failure_detail, log_tail,
  stop_requested_at, updated_at, version)
  on bakery.preview_starts to bakery_app;
