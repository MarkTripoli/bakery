create unique index notifications_run_stopped_unique
  on bakery.notifications (organization_id, recipient_id, run_id)
  where kind = 'run_stopped';
