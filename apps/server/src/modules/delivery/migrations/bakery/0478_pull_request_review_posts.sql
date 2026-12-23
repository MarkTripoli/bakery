create table bakery.pull_request_review_posts (
  organization_id uuid not null,
  effect_key text not null,
  run_id uuid not null,
  repository_id uuid not null,
  provider_number integer not null,
  head_sha text not null,
  state text not null default 'recorded',
  provider_review_id text,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  primary key (organization_id, effect_key)
);

grant select, insert, update, delete
  on bakery.pull_request_review_posts to bakery_app;
