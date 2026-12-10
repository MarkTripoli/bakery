alter table bakery.organization_agent_defaults
  add column answering_agent_id uuid,
  add constraint organization_agent_defaults_answering_fk
    foreign key (organization_id, answering_agent_id)
    references bakery.agent_definitions (organization_id, id);
