alter table bakery.integration_event_subscriptions
  add constraint integration_event_subscriptions_connection_identity_unique
  unique (organization_id, id, connection_id);

create table bakery.integration_event_subscription_sources (
  organization_id uuid not null,
  subscription_id uuid not null,
  connection_id uuid not null,
  source_resource_id uuid not null,

  constraint integration_event_subscription_sources_pkey
    primary key (subscription_id, source_resource_id),
  constraint integration_event_subscription_sources_subscription_fk
    foreign key (organization_id, subscription_id, connection_id)
    references bakery.integration_event_subscriptions
      (organization_id, id, connection_id)
    on delete cascade,
  constraint integration_event_subscription_sources_source_fk
    foreign key (organization_id, source_resource_id, connection_id)
    references bakery.integration_resources (organization_id, id, connection_id)
    on delete restrict
);

create index integration_event_subscription_sources_source_idx
  on bakery.integration_event_subscription_sources
    (organization_id, source_resource_id);

alter table bakery.integration_event_subscriptions
  alter column source_resource_id drop not null;

alter table bakery.integration_event_subscriptions
  add column projection_id text,
  add column action_id text,
  add column action_version integer,
  add column sender_principal_id uuid;

alter table bakery.integration_event_subscriptions
  add constraint integration_event_subscriptions_sender_fk
    foreign key (sender_principal_id)
    references bakery.principals (id)
    on delete restrict;

create index integration_event_subscriptions_organization_connection_idx
  on bakery.integration_event_subscriptions (organization_id, connection_id, id);

grant select, insert, delete
  on bakery.integration_event_subscription_sources to bakery_app;
grant update (projection_id, action_id, action_version, sender_principal_id,
  destination_id, updated_at, version)
  on bakery.integration_event_subscriptions to bakery_app;
