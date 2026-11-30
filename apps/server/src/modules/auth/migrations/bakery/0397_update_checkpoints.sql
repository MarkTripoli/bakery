create table bakery.update_checkpoints (
  id uuid primary key,
  created_at timestamptz not null default now(),
  pause_entered_at timestamptz not null,
  release_sha text,
  snapshot jsonb not null,
  status text not null default 'open',
  blocked_code text,
  resolved_at timestamptz
);

create index update_checkpoints_pause_idx
  on bakery.update_checkpoints (pause_entered_at, created_at desc);

grant select on bakery.update_checkpoints to bakery_app;
grant update (status, blocked_code, resolved_at)
  on bakery.update_checkpoints to bakery_app;
