create table bakery.workflow_edit_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  draft_id uuid not null,
  base_draft_version integer not null,
  conversation_id uuid,
  turn_id uuid,
  definition jsonb not null,
  digest text not null,
  change_summary jsonb not null,
  status text not null default 'proposed',
  proposed_by uuid not null,
  decided_by uuid,
  decided_at timestamptz,
  applied_draft_version integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint workflow_edit_proposals_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint workflow_edit_proposals_workflow_fk
    foreign key (organization_id, workflow_id)
    references bakery.workflow_definitions (organization_id, id)
    on delete cascade,
  constraint workflow_edit_proposals_conversation_fk
    foreign key (organization_id, conversation_id)
    references bakery.conversations (organization_id, id)
    on delete set null (conversation_id),
  constraint workflow_edit_proposals_turn_fk
    foreign key (organization_id, turn_id)
    references bakery.conversation_turns (organization_id, id)
    on delete set null (turn_id),
  constraint workflow_edit_proposals_proposed_by_fk
    foreign key (proposed_by)
    references bakery.principals (id) on delete restrict,
  constraint workflow_edit_proposals_decided_by_fk
    foreign key (decided_by)
    references bakery.principals (id) on delete restrict,
  constraint workflow_edit_proposals_organization_id_unique
    unique (organization_id, id)
);

create index workflow_edit_proposals_workflow_idx
  on bakery.workflow_edit_proposals (
    organization_id, workflow_id, created_at, id
  );

grant select, insert on bakery.workflow_edit_proposals to bakery_app;
grant update (status, decided_by, decided_at, applied_draft_version,
  updated_at, version)
  on bakery.workflow_edit_proposals
  to bakery_app;
