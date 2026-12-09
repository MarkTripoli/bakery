create table bakery.repository_preview_commands (
  organization_id uuid not null,
  repository_id uuid not null,
  version integer not null default 1,
  command text,
  port integer,
  default_command text,
  default_source text,
  default_readable boolean not null default false,
  default_observed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  updated_by uuid,
  primary key (organization_id, repository_id),
  constraint repository_preview_commands_repository_fk
    foreign key (organization_id, repository_id)
    references bakery.repositories (organization_id, id) on delete cascade,
  constraint repository_preview_commands_updated_by_fk
    foreign key (updated_by) references bakery.principals (id)
);

grant select, insert, update (version, command, port, default_command,
  default_source, default_readable, default_observed_at, updated_at,
  updated_by)
  on bakery.repository_preview_commands to bakery_app;
