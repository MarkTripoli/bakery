alter table bakery.usage_records alter column budget_reservation_id drop not null;
alter table bakery.batches alter column max_spend_usd drop not null;
grant update (input) on bakery.jobs to bakery_app;
