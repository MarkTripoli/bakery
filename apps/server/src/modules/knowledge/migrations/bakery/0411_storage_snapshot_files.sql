create table bakery.storage_snapshot_files (
  organization_id uuid not null,
  revision text not null,
  path text not null,
  file_version_id uuid not null,
  sha256 text not null,
  constraint storage_snapshot_files_pkey
    primary key (organization_id, revision, file_version_id),
  constraint storage_snapshot_files_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade
);

create index storage_snapshot_files_version_idx
  on bakery.storage_snapshot_files (organization_id, file_version_id);

grant select, insert, delete on bakery.storage_snapshot_files to bakery_app;
