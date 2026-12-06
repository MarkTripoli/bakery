alter table bakery.seat_memory_entries
  add column retired_by_principal_id uuid,
  add constraint seat_memory_entries_retired_by_principal_fk
    foreign key (retired_by_principal_id)
    references bakery.principals (id) on delete set null;

create index seat_memory_entries_retired_by_principal_idx
  on bakery.seat_memory_entries (retired_by_principal_id)
  where retired_by_principal_id is not null;

grant update (retired_by_principal_id)
  on bakery.seat_memory_entries to bakery_app;
