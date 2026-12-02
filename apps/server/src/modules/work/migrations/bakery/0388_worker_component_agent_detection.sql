alter table bakery.worker_components
  add column agent_key text,
  add column sign_in_state text,
  add column support text,
  add column supported_range text,
  add column detection_trigger text;

grant insert (
    agent_key, sign_in_state, support, supported_range, detection_trigger
  )
  on bakery.worker_components
  to bakery_app;
grant update (
    agent_key, sign_in_state, support, supported_range, detection_trigger
  )
  on bakery.worker_components
  to bakery_app;
