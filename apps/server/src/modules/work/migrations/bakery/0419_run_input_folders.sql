create table bakery.run_input_folders (
  id uuid primary key,
  organization_id uuid not null,
  run_id uuid not null,
  input_name text not null,
  storage_path text not null,
  entry_id uuid not null,
  digest text not null,
  files jsonb not null,
  created_at timestamptz not null default now(),
  constraint run_input_folders_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint run_input_folders_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade,
  constraint run_input_folders_run_input_unique
    unique (organization_id, run_id, input_name)
);

grant select, insert on bakery.run_input_folders to bakery_app;

update bakery.jobs
   set context_inputs = (
     select jsonb_agg(pins.pin || '{"entryKind":"file"}'::jsonb order by pins.position)
       from jsonb_array_elements(context_inputs)
         with ordinality as pins(pin, position)
   )
 where context_inputs <> '[]'::jsonb;
