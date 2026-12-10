alter table bakery.conversations
  add column side_task_id uuid,
  add column side_principal_id uuid,
  add constraint conversations_side_pair check (
    (side_task_id is null) = (side_principal_id is null)
  ),
  add constraint conversations_side_task_fk
    foreign key (organization_id, side_task_id)
    references bakery.tasks (organization_id, id) on delete cascade,
  add constraint conversations_side_principal_fk
    foreign key (side_principal_id)
    references bakery.principals (id) on delete restrict;

create unique index conversations_side_chat_unique
  on bakery.conversations (organization_id, side_task_id, side_principal_id)
  where side_task_id is not null;
