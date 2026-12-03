create table bakery.sandbox_providers (
  id uuid primary key,
  organization_id uuid not null
    references bakery.organizations (id) on delete cascade,
  provider text not null,
  region text,
  time_limit_hours integer not null,
  spend_cap_usd_cents integer not null,
  status text not null default 'not_tested',
  secret_id uuid,
  credential_updated_at timestamptz,
  last_used_at timestamptz,
  created_by uuid not null,
  updated_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint sandbox_providers_organization_id_key
    unique (organization_id, id),
  constraint sandbox_providers_organization_provider_key
    unique (organization_id, provider),
  constraint sandbox_providers_provider_check
    check (provider ~ '^[a-z][a-z0-9-]*$' and length(provider) <= 64),
  constraint sandbox_providers_region_check
    check (region is null or length(region) between 1 and 64),
  constraint sandbox_providers_time_limit_check
    check (time_limit_hours between 1 and 168),
  constraint sandbox_providers_spend_cap_check
    check (spend_cap_usd_cents between 1 and 100000000),
  constraint sandbox_providers_status_check
    check (status in ('ready', 'key_rejected', 'not_tested')),
  constraint sandbox_providers_secret_fk
    foreign key (secret_id) references bakery.secrets (id),
  constraint sandbox_providers_created_by_fk
    foreign key (created_by) references bakery.principals (id),
  constraint sandbox_providers_updated_by_fk
    foreign key (updated_by) references bakery.principals (id)
);

create index sandbox_providers_organization_created_idx
  on bakery.sandbox_providers (organization_id, created_at, id);

create table bakery.sandbox_environments (
  id uuid primary key,
  organization_id uuid not null
    references bakery.organizations (id) on delete cascade,
  sandbox_provider_id uuid not null,
  owner_principal_id uuid not null,
  task_id uuid not null,
  run_id uuid,
  provider text not null,
  provider_environment_id text,
  started_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  spend_cap_usd_cents integer not null,
  spend_usd_cents integer not null default 0,
  state text not null default 'running',
  stop_reason text,
  stop_message text,
  stop_decided_at timestamptz,
  destroyed_at timestamptz,
  destroy_attempts integer not null default 0,
  last_destroy_error text,
  updated_at timestamptz not null default now(),
  constraint sandbox_environments_organization_id_key
    unique (organization_id, id),
  constraint sandbox_environments_provider_fk
    foreign key (organization_id, sandbox_provider_id)
    references bakery.sandbox_providers (organization_id, id)
    on delete cascade,
  constraint sandbox_environments_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade,
  constraint sandbox_environments_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade,
  constraint sandbox_environments_owner_fk
    foreign key (owner_principal_id) references bakery.principals (id),
  constraint sandbox_environments_state_check
    check (state in ('running', 'paused', 'destroyed')),
  constraint sandbox_environments_stop_reason_check
    check (
      stop_reason is null
      or stop_reason in ('time_limit', 'spend_cap', 'finished', 'start_failed')
    ),
  constraint sandbox_environments_destroyed_reason_check
    check (state <> 'destroyed' or (stop_reason is not null and destroyed_at is not null)),
  constraint sandbox_environments_spend_check
    check (spend_usd_cents >= 0 and spend_cap_usd_cents > 0),
  constraint sandbox_environments_provider_environment_check
    check (provider_environment_id is null or length(provider_environment_id) between 1 and 200)
);

create index sandbox_environments_live_deadline_idx
  on bakery.sandbox_environments (deadline_at, id)
  where state <> 'destroyed';
create index sandbox_environments_task_idx
  on bakery.sandbox_environments (organization_id, task_id, started_at, id);

revoke all on bakery.sandbox_providers from bakery_app;
grant select, insert on bakery.sandbox_providers to bakery_app;
grant update (region, time_limit_hours, spend_cap_usd_cents, status, secret_id,
  credential_updated_at, last_used_at, updated_by, updated_at, version)
  on bakery.sandbox_providers to bakery_app;

revoke all on bakery.sandbox_environments from bakery_app;
grant select, insert on bakery.sandbox_environments to bakery_app;
grant update (provider_environment_id, deadline_at, spend_usd_cents, state,
  stop_reason, stop_message, stop_decided_at, destroyed_at, destroy_attempts,
  last_destroy_error, updated_at)
  on bakery.sandbox_environments to bakery_app;
