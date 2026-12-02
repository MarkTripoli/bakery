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

insert into bakery.integration_event_subscription_sources (
  organization_id, subscription_id, connection_id, source_resource_id
)
select organization_id, id, connection_id, source_resource_id
  from bakery.integration_event_subscriptions;

drop index bakery.integration_event_subscriptions_source_idx;
alter table bakery.integration_event_subscriptions
  drop column source_resource_id;

alter table bakery.integration_event_subscriptions
  add column projection_id text,
  add column action_id text,
  add column action_version integer,
  add column sender_principal_id uuid;

update bakery.integration_event_subscriptions as subscription
   set projection_id = 'default',
       action_id = 'webhooks.event.deliver',
       action_version = 1,
       sender_principal_id = connection.created_by
  from bakery.integration_connections as connection
 where connection.organization_id = subscription.organization_id
   and connection.id = subscription.connection_id;

alter table bakery.integration_event_subscriptions
  alter column projection_id set not null,
  alter column action_id set not null,
  alter column action_version set not null,
  alter column sender_principal_id set not null,
  add constraint integration_event_subscriptions_projection_id_length
    check (char_length(projection_id) between 1 and 200),
  add constraint integration_event_subscriptions_action_id_length
    check (char_length(action_id) between 1 and 200),
  add constraint integration_event_subscriptions_action_version_positive
    check (action_version >= 1),
  add constraint integration_event_subscriptions_event_kinds_bounded
    check (cardinality(event_kinds) between 1 and 100),
  add constraint integration_event_subscriptions_status_known
    check (status in ('active', 'disabled', 'revoked')),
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
