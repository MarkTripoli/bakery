create table bakery.organization_agent_defaults (
  organization_id uuid primary key
    references bakery.organizations (id) on delete cascade,
  writer_agent_id uuid,
  reviewer_agent_id uuid,
  version integer not null default 1,
  updated_by_principal_id uuid not null
    references bakery.principals (id) on delete restrict,
  updated_at timestamptz not null default now(),
  constraint organization_agent_defaults_writer_fk
    foreign key (organization_id, writer_agent_id)
    references bakery.agent_definitions (organization_id, id),
  constraint organization_agent_defaults_reviewer_fk
    foreign key (organization_id, reviewer_agent_id)
    references bakery.agent_definitions (organization_id, id)
);

grant select, insert, update on bakery.organization_agent_defaults to bakery_app;
