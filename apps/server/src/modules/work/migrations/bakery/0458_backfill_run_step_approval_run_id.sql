update bakery.questions as q
   set run_id = run.id
  from bakery.workflow_runs as run
 where q.kind = 'approval'
   and q.subject_type = 'run_step'
   and q.run_id is null
   and run.organization_id = q.organization_id
   and run.id::text = regexp_replace(q.subject_id, '^run_step:', '');
