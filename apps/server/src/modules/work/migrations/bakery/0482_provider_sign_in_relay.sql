alter table bakery.worker_provider_auth_attempts
  add column browser_public_key text,
  add column worker_public_key text,
  add column link text,
  add column code_needed boolean,
  add column device_code_envelope jsonb,
  add column code_envelope jsonb,
  add column code_received_at timestamptz;

grant update (
    browser_public_key, worker_public_key, link, code_needed,
    device_code_envelope, code_envelope, code_received_at
  )
  on bakery.worker_provider_auth_attempts
  to bakery_app;
