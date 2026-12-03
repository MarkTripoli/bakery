alter table bakery.conversation_turns
  add column opened_workflow_drafts jsonb;

grant update (opened_workflow_drafts)
  on bakery.conversation_turns
  to bakery_app;
