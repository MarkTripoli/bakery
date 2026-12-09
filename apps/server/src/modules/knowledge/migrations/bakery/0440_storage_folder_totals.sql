create table bakery.storage_folder_totals (
  organization_id uuid not null,
  folder_id uuid not null,
  generation integer not null default 1,
  counted_generation integer,
  size_bytes bigint,
  file_count integer,
  counted_at timestamptz,
  constraint storage_folder_totals_pkey
    primary key (organization_id, folder_id),
  constraint storage_folder_totals_folder_fk
    foreign key (organization_id, folder_id)
    references bakery.storage_entries (organization_id, id) on delete cascade,
  constraint storage_folder_totals_counted_check
    check (
      (counted_generation is null and size_bytes is null
        and file_count is null and counted_at is null)
      or (counted_generation is not null and size_bytes is not null
        and file_count is not null and counted_at is not null)
    )
);

grant select, insert on bakery.storage_folder_totals to bakery_app;
grant update (
  generation, counted_generation, size_bytes, file_count, counted_at
) on bakery.storage_folder_totals to bakery_app;
