alter table bakery.jobs
  add column fallback_pin jsonb;

grant insert (fallback_pin) on bakery.jobs to bakery_app;
grant update (installation_reservation_id) on bakery.jobs to bakery_app;

create table bakery.model_fallbacks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  run_id uuid not null,
  run_step_id uuid not null,
  job_id uuid not null,
  attempt_id uuid,
  from_model text not null,
  to_provider text not null,
  to_model text not null,
  reason text not null,
  resets_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint model_fallbacks_organization_fk
    foreign key (organization_id)
    references bakery.organizations (id) on delete cascade,
  constraint model_fallbacks_run_fk
    foreign key (organization_id, run_id)
    references bakery.workflow_runs (organization_id, id) on delete cascade,
  constraint model_fallbacks_step_fk
    foreign key (organization_id, run_step_id)
    references bakery.run_steps (organization_id, id) on delete cascade,
  constraint model_fallbacks_job_fk
    foreign key (organization_id, job_id)
    references bakery.jobs (organization_id, id) on delete cascade,
  constraint model_fallbacks_job_unique unique (organization_id, job_id)
);

create index model_fallbacks_run_step_idx
  on bakery.model_fallbacks (organization_id, run_step_id);

grant select, insert on bakery.model_fallbacks to bakery_app;
