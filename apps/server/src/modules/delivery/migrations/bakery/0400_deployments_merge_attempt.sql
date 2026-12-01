alter table bakery.deployments
  add column merge_attempt_id uuid,
  add constraint deployments_merge_attempt_fk
    foreign key (organization_id, merge_attempt_id)
    references bakery.pull_request_merge_attempts (organization_id, id);

create index deployments_merge_attempt_idx
  on bakery.deployments (organization_id, merge_attempt_id)
  where merge_attempt_id is not null;
