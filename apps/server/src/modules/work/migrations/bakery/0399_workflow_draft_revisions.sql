create table bakery.workflow_draft_revisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  draft_id uuid not null,
  draft_version integer not null,
  source_yaml text not null,
  definition jsonb not null,
  digest text not null,
  starts jsonb not null,
  written_by uuid not null,
  replaced_by uuid not null,
  replaced_at timestamptz not null default now(),
  constraint workflow_draft_revisions_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint workflow_draft_revisions_workflow_fk
    foreign key (organization_id, workflow_id)
    references bakery.workflow_definitions (organization_id, id)
    on delete cascade,
  constraint workflow_draft_revisions_draft_fk
    foreign key (organization_id, draft_id)
    references bakery.workflow_drafts (organization_id, id)
    on delete cascade,
  constraint workflow_draft_revisions_written_by_fk
    foreign key (written_by)
    references bakery.principals (id) on delete restrict,
  constraint workflow_draft_revisions_replaced_by_fk
    foreign key (replaced_by)
    references bakery.principals (id) on delete restrict,
  constraint workflow_draft_revisions_organization_id_unique
    unique (organization_id, id),
  constraint workflow_draft_revisions_draft_version_unique
    unique (organization_id, draft_id, draft_version)
);

create index workflow_draft_revisions_workflow_idx
  on bakery.workflow_draft_revisions (
    organization_id, workflow_id, draft_version desc, id desc
  );

grant select, insert on bakery.workflow_draft_revisions to bakery_app;
