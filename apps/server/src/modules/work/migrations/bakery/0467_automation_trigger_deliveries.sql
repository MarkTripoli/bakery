alter table bakery.automation_firings
  add column delivery_key text,
  add column delivery_digest text,
  add column delivery_receipt jsonb,
  add constraint automation_firings_delivery_complete
    check (
      (delivery_key is null and delivery_digest is null)
      or (delivery_key is not null and delivery_digest is not null)
    );

create unique index automation_firings_delivery_unique
  on bakery.automation_firings (organization_id, automation_version_id, delivery_key)
  where delivery_key is not null;

grant update (delivery_receipt)
  on bakery.automation_firings
  to bakery_app;
