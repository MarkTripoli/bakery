create table bakery.seat_memory_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  seat text not null,
  source_artifact_id uuid not null,
  source_artifact_version_id uuid not null,
  source_revision text not null,
  revision integer not null,
  supersedes_id uuid,
  body text not null,
  promoted_by_run_id uuid,
  promoted_by_step_key text not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by_entry_id uuid,
  constraint seat_memory_entries_organization_id_unique
    unique (organization_id, id),
  constraint seat_memory_entries_revision_unique
    unique (organization_id, workflow_id, seat, source_artifact_id, revision),
  constraint seat_memory_entries_workflow_fk
    foreign key (organization_id, workflow_id)
    references bakery.workflow_definitions (organization_id, id)
    on delete cascade,
  constraint seat_memory_entries_source_fk
    foreign key (organization_id, source_artifact_id, source_artifact_version_id)
    references bakery.artifact_versions (organization_id, artifact_id, id)
    on delete cascade,
  constraint seat_memory_entries_supersedes_fk
    foreign key (organization_id, supersedes_id)
    references bakery.seat_memory_entries (organization_id, id)
    on delete cascade,
  constraint seat_memory_entries_retired_by_fk
    foreign key (organization_id, retired_by_entry_id)
    references bakery.seat_memory_entries (organization_id, id)
    on delete set null (retired_by_entry_id),
  constraint seat_memory_entries_promoted_by_run_fk
    foreign key (organization_id, promoted_by_run_id)
    references bakery.workflow_runs (organization_id, id)
    on delete set null (promoted_by_run_id)
);

create index seat_memory_entries_seat_idx
  on bakery.seat_memory_entries
    (organization_id, workflow_id, seat, created_at desc, id desc);

create index seat_memory_entries_supersedes_idx
  on bakery.seat_memory_entries (organization_id, supersedes_id)
  where supersedes_id is not null;

create index seat_memory_entries_source_idx
  on bakery.seat_memory_entries
    (organization_id, source_artifact_id, source_artifact_version_id);

create index seat_memory_entries_promoted_by_run_idx
  on bakery.seat_memory_entries (organization_id, promoted_by_run_id)
  where promoted_by_run_id is not null;

create index seat_memory_entries_retired_by_idx
  on bakery.seat_memory_entries (organization_id, retired_by_entry_id)
  where retired_by_entry_id is not null;

grant select, insert on bakery.seat_memory_entries to bakery_app;
grant update (retired_at, retired_by_entry_id)
  on bakery.seat_memory_entries to bakery_app;
