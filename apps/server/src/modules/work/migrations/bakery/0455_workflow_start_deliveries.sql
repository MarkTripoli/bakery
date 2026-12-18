alter table bakery.workflow_start_firings
  add column delivery_key text;

create unique index workflow_start_firings_delivery_unique
  on bakery.workflow_start_firings (
    organization_id, workflow_id, start_id, delivery_key
  )
  where delivery_key is not null;
