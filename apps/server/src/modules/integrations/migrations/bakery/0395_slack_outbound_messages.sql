create table bakery.slack_outbound_messages (
  id uuid primary key,
  organization_id uuid not null,
  binding_id uuid not null references bakery.slack_thread_bindings (id)
    on delete cascade,
  conversation_id uuid not null,
  kind text not null,
  source_id uuid not null,
  body text not null,
  blocks jsonb,
  state text not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  failure_code text,
  slack_ts text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint slack_outbound_messages_source_unique
    unique (organization_id, kind, source_id),
  constraint slack_outbound_messages_conversation_fk
    foreign key (organization_id, conversation_id)
    references bakery.conversations (organization_id, id) on delete cascade
);
create index slack_outbound_messages_due_idx
  on bakery.slack_outbound_messages (state, next_attempt_at, id);
create index slack_outbound_messages_binding_idx
  on bakery.slack_outbound_messages (binding_id);
create index slack_outbound_messages_conversation_idx
  on bakery.slack_outbound_messages (organization_id, conversation_id, id);

grant select, insert on bakery.slack_outbound_messages to bakery_app;
grant update (state, attempts, next_attempt_at, failure_code, slack_ts,
  delivered_at, updated_at, version)
  on bakery.slack_outbound_messages to bakery_app;
