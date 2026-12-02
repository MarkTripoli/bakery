create table bakery.acp_registry_agents (
  agent_key text primary key,
  display_name text not null,
  program text not null,
  launch_args jsonb not null,
  checked_at timestamptz not null
);

grant select on bakery.acp_registry_agents to bakery_app;
