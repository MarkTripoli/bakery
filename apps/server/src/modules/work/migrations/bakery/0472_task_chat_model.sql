alter table bakery.tasks
  add column chat_model text;

alter table bakery.conversation_turns
  add column model text;
