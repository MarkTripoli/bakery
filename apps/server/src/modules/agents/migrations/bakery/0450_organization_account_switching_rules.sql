create table bakery.organization_account_switching_rules (
  organization_id uuid primary key
    references bakery.organizations (id) on delete cascade,
  rules jsonb not null default '[]'::jsonb,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

grant select, insert, update on bakery.organization_account_switching_rules to bakery_app;
