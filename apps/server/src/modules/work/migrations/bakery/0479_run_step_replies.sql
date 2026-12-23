alter table bakery.workflow_runs
  add column step_replies boolean not null default false;

alter table bakery.workflow_runs
  alter column step_replies set default true;

grant select (step_replies) on bakery.workflow_runs to bakery_app;
