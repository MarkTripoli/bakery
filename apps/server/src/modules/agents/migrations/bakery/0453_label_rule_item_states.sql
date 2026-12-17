create table bakery.label_rule_item_states (
  id uuid primary key,
  organization_id uuid not null
    references bakery.organizations (id) on delete cascade,
  item_kind text not null,
  item_ref text not null,
  task_id uuid,
  repository_id uuid,
  labels jsonb not null default '[]'::jsonb,
  effects jsonb not null default '{}'::jsonb,
  priority_ordinal integer,
  held boolean not null default false,
  observed_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, item_kind, item_ref)
);

create index label_rule_item_states_task
  on bakery.label_rule_item_states (organization_id, task_id)
  where task_id is not null;

grant select, insert, update on bakery.label_rule_item_states to bakery_app;
