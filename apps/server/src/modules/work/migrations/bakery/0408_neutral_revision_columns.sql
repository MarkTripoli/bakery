alter table bakery.tasks rename column base_sha to base_revision;
alter table bakery.workflow_runs rename column base_sha to base_revision;
alter table bakery.jobs rename column base_sha to base_revision;
alter table bakery.artifact_versions
  rename column subject_head_sha to subject_revision;
alter table bakery.artifact_versions
  rename column subject_base_sha to subject_base_revision;
alter table bakery.previews rename column head_sha to revision;
