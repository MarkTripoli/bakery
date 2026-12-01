create table bakery.slack_interaction_receipts (
  id uuid primary key,
  organization_id uuid not null,
  installation_id uuid not null,
  app_id text not null,
  team_id text not null,
  user_id text not null,
  action_ts text not null,
  channel_id text not null,
  message_ts text not null,
  request_id text not null,
  decision text not null,
  payload_digest text not null,
  status text not null,
  outcome text,
  failure_code text,
  attempts integer not null default 0,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz,
  expires_at timestamptz not null,
  constraint slack_interaction_receipts_press_unique
    unique (app_id, team_id, user_id, action_ts),
  constraint slack_interaction_receipts_installation_fk
    foreign key (organization_id, installation_id)
    references bakery.slack_installations (organization_id, id)
    on delete cascade
);
create index slack_interaction_receipts_due_idx
  on bakery.slack_interaction_receipts (status, updated_at, id);
create index slack_interaction_receipts_expiry_idx
  on bakery.slack_interaction_receipts (expires_at, id);
create index slack_interaction_receipts_installation_idx
  on bakery.slack_interaction_receipts (organization_id, installation_id);

grant select, insert, delete on bakery.slack_interaction_receipts to bakery_app;
grant update (status, outcome, failure_code, attempts, updated_at, processed_at)
  on bakery.slack_interaction_receipts to bakery_app;
