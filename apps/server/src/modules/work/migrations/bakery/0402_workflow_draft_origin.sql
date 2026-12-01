alter table bakery.workflow_drafts
  add column origin_definition_proposal_id uuid,
  add column origin_edit_proposal_id uuid,
  add constraint workflow_drafts_origin_definition_proposal_fk
    foreign key (organization_id, origin_definition_proposal_id)
    references bakery.workflow_definition_proposals (organization_id, id)
    on delete set null (origin_definition_proposal_id),
  add constraint workflow_drafts_origin_edit_proposal_fk
    foreign key (organization_id, origin_edit_proposal_id)
    references bakery.workflow_edit_proposals (organization_id, id)
    on delete set null (origin_edit_proposal_id);

alter table bakery.workflow_draft_revisions
  add column origin_definition_proposal_id uuid,
  add column origin_edit_proposal_id uuid,
  add constraint workflow_draft_revisions_origin_definition_proposal_fk
    foreign key (organization_id, origin_definition_proposal_id)
    references bakery.workflow_definition_proposals (organization_id, id)
    on delete set null (origin_definition_proposal_id),
  add constraint workflow_draft_revisions_origin_edit_proposal_fk
    foreign key (organization_id, origin_edit_proposal_id)
    references bakery.workflow_edit_proposals (organization_id, id)
    on delete set null (origin_edit_proposal_id);

grant update (origin_definition_proposal_id, origin_edit_proposal_id)
  on bakery.workflow_drafts to bakery_app;
