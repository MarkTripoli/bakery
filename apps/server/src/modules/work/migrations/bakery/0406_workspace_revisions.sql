create table bakery.workspace_revisions (
  id uuid primary key,
  organization_id uuid not null,
  run_id uuid not null,
  run_step_id uuid,
  workspace_name text not null,
  workspace_kind text not null,
  revision text not null,
  base_id uuid,
  created_at timestamptz not null default now(),
  constraint workspace_revisions_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint workspace_revisions_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade,
  constraint workspace_revisions_step_fk
    foreign key (organization_id, run_id, run_step_id)
    references bakery.run_steps (organization_id, run_id, id) on delete cascade,
  constraint workspace_revisions_chain_unique
    unique (organization_id, run_id, workspace_name, id),
  constraint workspace_revisions_base_fk
    foreign key (organization_id, run_id, workspace_name, base_id)
    references bakery.workspace_revisions
      (organization_id, run_id, workspace_name, id) on delete cascade
);

create unique index workspace_revisions_successor_unique
  on bakery.workspace_revisions (organization_id, base_id)
  where base_id is not null;

create unique index workspace_revisions_start_unique
  on bakery.workspace_revisions (organization_id, run_id, workspace_name)
  where base_id is null;

create index workspace_revisions_run_idx
  on bakery.workspace_revisions (organization_id, run_id, workspace_name, created_at);

grant select, insert on bakery.workspace_revisions to bakery_app;
