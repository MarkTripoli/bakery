alter table bakery.job_attempts
  add column preview_tunnel_at timestamptz;

grant update (preview_tunnel_at)
  on bakery.job_attempts
  to bakery_app;
