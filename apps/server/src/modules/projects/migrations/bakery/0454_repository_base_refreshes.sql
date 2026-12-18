create table bakery.repository_base_refreshes (
  organization_id uuid not null,
  repository_id uuid not null,
  lease_owner uuid,
  leased_until timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, repository_id),
  constraint repository_base_refreshes_repository_fk
    foreign key (organization_id, repository_id)
    references bakery.repositories (organization_id, id) on delete cascade,
  constraint repository_base_refreshes_attempts_check check (attempts >= 0)
);

create index repository_base_refreshes_due_idx
  on bakery.repository_base_refreshes (next_attempt_at, organization_id, repository_id)
  where next_attempt_at is not null;

grant select, insert, update (lease_owner, leased_until, attempts,
  next_attempt_at, last_error_code, updated_at)
  on bakery.repository_base_refreshes to bakery_app;
