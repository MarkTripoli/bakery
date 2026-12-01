alter table bakery.worker_provider_bindings
  add column disabled_by_principal_id uuid
    references bakery.principals (id) on delete set null,
  add column disabled_at timestamptz,
  add column signed_out_by_principal_id uuid
    references bakery.principals (id) on delete set null,
  add column signed_out_at timestamptz;

grant update (
    disabled_by_principal_id, disabled_at,
    signed_out_by_principal_id, signed_out_at
  )
  on bakery.worker_provider_bindings
  to bakery_app;
