create table bakery.task_references (
  organization_id uuid not null,
  task_id uuid not null,
  position smallint not null,
  reference_type text not null,
  reference_key text not null,
  status text not null,
  title text,
  state text,
  fetched_at timestamptz not null,
  artifact_id uuid not null,
  artifact_version_id uuid not null,
  constraint task_references_pk
    primary key (organization_id, task_id, position),
  constraint task_references_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint task_references_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade
);

grant select, insert on bakery.task_references to bakery_app;
