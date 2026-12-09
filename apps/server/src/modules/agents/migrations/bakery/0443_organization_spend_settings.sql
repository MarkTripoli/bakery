create table bakery.organization_spend_settings (
  organization_id uuid primary key
    references bakery.organizations (id) on delete cascade,
  enforce_limits boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

grant select, insert, update on bakery.organization_spend_settings to bakery_app;
