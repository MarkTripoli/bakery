alter table bakery.worker_components
  add column source text,
  add column feature_steering boolean,
  add column feature_tool_gateway boolean,
  add column feature_usage boolean;

grant insert (source, feature_steering, feature_tool_gateway, feature_usage)
  on bakery.worker_components
  to bakery_app;
grant update (source, feature_steering, feature_tool_gateway, feature_usage)
  on bakery.worker_components
  to bakery_app;
