-- Hosts the checks of a repository may reach over HTTPS on port 443. The list
-- is not part of the repository profile, so editing it changes no profile
-- digest; the server reads it each time a quality.check job is claimed.
--
-- repository_check_host_lists holds one row per repository: the defaults the
-- latest default-branch inspection found in the package files (registry hosts
-- with the file each was found in), whether those files could be read, and
-- the version an admin save names as If-Match. version 0 means no admin has
-- saved a list yet, so the defaults alone apply.
--
-- repository_check_hosts holds the saved list: every allowed host and every
-- removed default, with who added a host and when.
--
-- Structure only: validation, authorization and the compare-and-swap rule are
-- enforced in TypeScript. No CHECK constraints, triggers or row-level security.
create table bakery.repository_check_host_lists (
  organization_id uuid not null,
  repository_id uuid not null,
  version integer not null default 0,
  defaults jsonb not null default '[]'::jsonb,
  defaults_readable boolean not null default false,
  defaults_observed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  updated_by uuid,
  primary key (organization_id, repository_id),
  constraint repository_check_host_lists_repository_fk
    foreign key (organization_id, repository_id)
    references bakery.repositories (organization_id, id) on delete cascade,
  constraint repository_check_host_lists_updated_by_fk
    foreign key (updated_by) references bakery.principals (id)
);

create table bakery.repository_check_hosts (
  organization_id uuid not null,
  repository_id uuid not null,
  host text not null,
  source text not null,
  found_in text,
  removed boolean not null default false,
  added_by uuid,
  added_at timestamptz,
  primary key (organization_id, repository_id, host),
  constraint repository_check_hosts_list_fk
    foreign key (organization_id, repository_id)
    references bakery.repository_check_host_lists (organization_id, repository_id)
    on delete cascade,
  constraint repository_check_hosts_added_by_fk
    foreign key (added_by) references bakery.principals (id)
);

grant select, insert, update (version, defaults, defaults_readable,
  defaults_observed_at, updated_at, updated_by)
  on bakery.repository_check_host_lists to bakery_app;
grant select, insert, update, delete on bakery.repository_check_hosts
  to bakery_app;
