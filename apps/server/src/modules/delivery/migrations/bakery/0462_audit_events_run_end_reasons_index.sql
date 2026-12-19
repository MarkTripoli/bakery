drop index bakery.audit_events_run_end_recent_idx;

create index audit_events_run_end_recent_idx
  on bakery.audit_events
    (organization_id, resource_type, resource_id, created_at desc, id desc)
  where operation in (
    'workflow.plan_failed',
    'workflow.plan_canceled',
    'runs.dependency_cancel',
    'runs.reopen'
  );
