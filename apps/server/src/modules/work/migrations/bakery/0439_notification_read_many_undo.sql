alter table bakery.notification_read_batches
  add column marks_read boolean not null default true;

alter table bakery.notifications
  add column read_batch_previous_read_at timestamptz;

grant update (read_batch_previous_read_at)
  on bakery.notifications
  to bakery_app;
