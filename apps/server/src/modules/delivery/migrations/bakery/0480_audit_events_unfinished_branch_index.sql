create index audit_events_unfinished_branch_idx
  on bakery.audit_events
    (organization_id, resource_type, resource_id, created_at desc, id desc)
  where operation in (
    'unfinished_branch_pushed',
    'unfinished_branch_push_failed',
    'runs.reopen'
  );
