alter table bakery.provider_routes
  add column quota_blocked_until timestamptz;

create index provider_routes_quota_blocked_idx
  on bakery.provider_routes (organization_id, harness, provider_account_id)
  where quota_blocked_until is not null;

grant update (quota_blocked_until) on bakery.provider_routes to bakery_app;
