alter table bakery.workflow_runs
  add column step_replies boolean not null default false;

update bakery.workflow_runs
   set step_replies = true
 where created_at >= (
   select applied_at
     from bakery.schema_migrations
    where version = '0477_question_step_key'
 );

alter table bakery.workflow_runs
  alter column step_replies set default true;

grant select (step_replies) on bakery.workflow_runs to bakery_app;
