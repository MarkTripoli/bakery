alter table bakery.task_references
  alter column artifact_id drop not null,
  alter column artifact_version_id drop not null;
