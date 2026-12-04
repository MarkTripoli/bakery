create table bakery.task_targets (
  organization_id uuid not null,
  task_id uuid not null,
  file_id uuid not null,
  base_version_id uuid not null,
  state text not null default 'awaiting_result',
  result_version_id uuid,
  saved_file_id uuid,
  saved_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_targets_pk primary key (organization_id, task_id),
  constraint task_targets_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint task_targets_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade
);

create index task_targets_saved_version
  on bakery.task_targets (organization_id, saved_version_id);

grant select, insert, update on bakery.task_targets to bakery_app;
