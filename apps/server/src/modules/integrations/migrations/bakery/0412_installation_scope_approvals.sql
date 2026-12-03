create table bakery.integration_installation_scope_approvals (
  installation_id uuid not null,
  scope text not null,
  approved_by uuid not null,
  approved_at timestamptz not null,

  constraint integration_installation_scope_approvals_pkey
    primary key (installation_id, scope),
  constraint integration_installation_scope_approvals_installation_fk
    foreign key (installation_id)
    references bakery.integration_installations (id) on delete cascade,
  constraint integration_installation_scope_approvals_approved_by_fk
    foreign key (approved_by)
    references bakery.principals (id) on delete restrict
);

grant select, insert, delete
  on bakery.integration_installation_scope_approvals to bakery_app;
