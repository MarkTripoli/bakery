alter table bakery.mcp_use_grants alter column workflow_id drop not null;

alter table bakery.mcp_use_grants add column task_id uuid;

alter table bakery.mcp_use_grants
  add constraint mcp_use_grants_task_fk
    foreign key (organization_id, task_id)
    references bakery.tasks (organization_id, id) on delete cascade;

alter table bakery.mcp_use_grants
  add constraint mcp_use_grants_one_target
    check ((workflow_id is null) <> (task_id is null));

create unique index mcp_use_grants_live_task_unique
  on bakery.mcp_use_grants (organization_id, connection_id, task_id)
  where revoked_at is null and task_id is not null;
