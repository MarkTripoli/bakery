create table bakery.turn_work_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  conversation_id uuid not null,
  turn_id uuid not null,
  trigger_message_id uuid not null,
  output_message_id uuid,
  sequence bigint not null,
  outcome text not null,
  failure_code text,
  summary text not null,
  tools_used jsonb not null default '[]'::jsonb,
  files_changed jsonb not null default '[]'::jsonb,
  model text,
  started_at timestamptz,
  finished_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint turn_work_records_conversation_fk
    foreign key (organization_id, conversation_id)
    references bakery.conversations (organization_id, id) on delete cascade,
  constraint turn_work_records_turn_fk
    foreign key (organization_id, turn_id)
    references bakery.conversation_turns (organization_id, id)
    on delete cascade,
  constraint turn_work_records_trigger_message_fk
    foreign key (organization_id, conversation_id, trigger_message_id)
    references bakery.messages (organization_id, conversation_id, id)
    on delete cascade,
  constraint turn_work_records_output_message_fk
    foreign key (organization_id, conversation_id, output_message_id)
    references bakery.messages (organization_id, conversation_id, id)
    on delete cascade,
  constraint turn_work_records_turn_unique unique (organization_id, turn_id),
  constraint turn_work_records_sequence_unique
    unique (organization_id, conversation_id, sequence)
);

alter table bakery.questions
  add column feed_sequence bigint;

create index questions_conversation_feed_sequence_idx
  on bakery.questions (organization_id, conversation_id, feed_sequence, id)
  where feed_sequence is not null;

grant select, insert on bakery.turn_work_records to bakery_app;
grant insert (feed_sequence) on bakery.questions to bakery_app;
grant update (feed_sequence) on bakery.questions to bakery_app;
