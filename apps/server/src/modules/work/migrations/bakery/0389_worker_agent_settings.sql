create table bakery.worker_agent_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  worker_host_id uuid not null,
  agent_key text not null,
  enabled boolean not null default true,
  position integer not null,
  is_default boolean not null default false,
  auto_update boolean not null default false,
  auto_update_set_by uuid,
  auto_update_set_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint worker_agent_settings_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint worker_agent_settings_host_fk
    foreign key (organization_id, worker_host_id)
    references bakery.worker_hosts (organization_id, id) on delete cascade,
  constraint worker_agent_settings_set_by_fk
    foreign key (auto_update_set_by)
    references bakery.principals (id) on delete restrict,
  constraint worker_agent_settings_unique
    unique (worker_host_id, agent_key),
  constraint worker_agent_settings_organization_id_unique
    unique (organization_id, id)
);

grant select, insert
  on bakery.worker_agent_settings
  to bakery_app;
grant update (
    enabled, position, is_default, auto_update, auto_update_set_by,
    auto_update_set_at, updated_at, version
  )
  on bakery.worker_agent_settings
  to bakery_app;

grant update (slots)
  on bakery.worker_hosts
  to bakery_app;
