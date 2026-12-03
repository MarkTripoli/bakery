create index audit_events_agent_refusal_idx
  on bakery.audit_events
    (organization_id, resource_type, resource_id, created_at, id)
  where operation in ('runs.spawn.refused', 'runs.steer.refused');
