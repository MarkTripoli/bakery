create table bakery.label_rules (
  id uuid primary key,
  organization_id uuid not null
    references bakery.organizations (id) on delete cascade,
  name text not null,
  normalized_name text not null,
  description text not null,
  behaviours jsonb not null,
  trusted_actors jsonb not null default '[]'::jsonb,
  enabled boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, normalized_name)
);

create index label_rules_organization_page
  on bakery.label_rules (organization_id, created_at desc, id desc);

grant select, insert, update on bakery.label_rules to bakery_app;
