alter table bakery.model_provider_accounts
  add column owner_principal_id uuid,
  add column kind text,
  add column plan text,
  add constraint model_provider_accounts_owner_fk
    foreign key (owner_principal_id)
    references bakery.principals (id) on delete restrict;

create index model_provider_accounts_owner_idx
  on bakery.model_provider_accounts (organization_id, owner_principal_id);

grant update (plan)
  on bakery.model_provider_accounts
  to bakery_app;
