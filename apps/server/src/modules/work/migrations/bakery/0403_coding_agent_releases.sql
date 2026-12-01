create table bakery.coding_agent_releases (
  agent_key text primary key,
  latest_version text not null,
  checked_at timestamptz not null
);

grant select on bakery.coding_agent_releases to bakery_app;
