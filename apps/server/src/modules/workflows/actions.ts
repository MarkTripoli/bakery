import type { z } from "zod";
import {
  type ActionContext,
  ActionKind,
  ActionRegistry,
  assertRegisteredActions,
  HttpMethod,
} from "@bakery/contracts/action-registry";
import {
  assertImplementedActionRegistry,
  WorkflowImplementedAction,
  workflowImplementedActions,
} from "@bakery/contracts/implemented-actions";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "@bakery/contracts/contracts";
import { PostgresAuthorityRunner } from "../auth/adapters/authority-postgres.ts";
import { createPostgresCommandRunner } from "../../platform/command-replay.ts";
import type { PgDatabase } from "../../platform/database.ts";

export type WorkflowsActionHandlers = {
  listWorkflows: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<Workflow>"]>>;
  getWorkflow: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  createWorkflow: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.NamedDefinitionCreate>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  updateWorkflow: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.DefinitionUpdate>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  copyWorkflow: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowCopy>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  exportPackage: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.PackageExport>,
  ) => Promise<z.output<typeof contractSchemas.BakeryPackage>>;
  importPackage: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.PackageImport>,
  ) => Promise<z.output<typeof contractSchemas.PackageImportResult>>;
  listVersions: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<WorkflowVersion>"]>>;
  getVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowVersionPath>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersion>>;
  getVersionSkills: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowVersionPath>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersionSkills>>;
  listSeatMemory: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<SeatMemoryEntry>"]>>;
  retireSeatMemory: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.Empty>,
  ) => Promise<z.output<typeof contractSchemas.SeatMemoryRetired>>;
  createVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowVersionCreate>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersion>>;
  updateVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowDraftUpdate>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersion>>;
  publishVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowVersionPublish>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersion>>;
  activate: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowActivationCreate>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  validate: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowValidation>,
  ) => Promise<z.output<typeof contractSchemas.ValidationReport>>;
  testRun: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowTestRunCreate>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowTestRun>>;
  createListing: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowListingCreate>,
  ) => Promise<z.output<typeof contractSchemas.Workflow>>;
  getProposal: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowDefinitionProposal>>;
  decideProposal: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowDefinitionProposalDecision>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowDefinitionProposal>>;
  listDraftRevisions: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<WorkflowDraftRevision>"]>>;
  undoDraft: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.Empty>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowVersion>>;
  getStartAddress: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowStartAddressGet>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowStartAddress>>;
  createEditProposal: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowEditProposalCreate>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowEditProposal>>;
  listEditProposals: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<WorkflowEditProposal>"]>>;
  getEditProposal: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowEditProposal>>;
  decideEditProposal: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowEditProposalDecision>,
  ) => Promise<z.output<typeof contractSchemas.WorkflowEditProposal>>;
  createPublishGrant: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.DefinitionPublishGrantCreate>,
  ) => Promise<z.output<typeof contractSchemas.DefinitionPublishGrant>>;
  deletePublishGrant: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<null>;
  createAgentPowerGrant: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AgentPowerGrantCreate>,
  ) => Promise<z.output<typeof contractSchemas.AgentPowerGrant>>;
  deleteAgentPowerGrant: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<null>;
};

export function createWorkflowsActionRegistry(
  database: PgDatabase,
  handlers: WorkflowsActionHandlers,
): ActionRegistry {
  const registry = new ActionRegistry(
    new PostgresAuthorityRunner(database),
    createPostgresCommandRunner(),
  );
  const queryPolicy = {
    type: ActionKind.Query,
    access: ActionAccess.Developer,
    organizationContext: OrganizationContextPolicy.RequiredAuthenticatedContext,
  } as const;
  const commandPolicy = {
    ...queryPolicy,
    type: ActionKind.Command,
    access: ActionAccess.Admin,
  } as const;
  // Validation is a POST with an Idempotency-Key but only needs Developer
  // access.
  const validatePolicy = {
    ...queryPolicy,
    type: ActionKind.Command,
  } as const;

  registry.register({
    name: WorkflowImplementedAction.WorkflowsList,
    method: HttpMethod.Get,
    path: "/v1/workflows",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<Workflow>"],
    policy: queryPolicy,
    handler: handlers.listWorkflows,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowsGet,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.Workflow,
    policy: queryPolicy,
    handler: handlers.getWorkflow,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows",
    input: contractSchemas.NamedDefinitionCreate,
    output: contractSchemas.Workflow,
    policy: commandPolicy,
    handler: handlers.createWorkflow,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowsUpdate,
    method: HttpMethod.Patch,
    path: "/v1/workflows/:id",
    input: contractSchemas.DefinitionUpdate,
    output: contractSchemas.Workflow,
    policy: commandPolicy,
    handler: handlers.updateWorkflow,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowsCopy,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/copy",
    input: contractSchemas.WorkflowCopy,
    output: contractSchemas.Workflow,
    policy: commandPolicy,
    // The copy is a new resource, like `workflows.create`.
    successStatus: 201,
    handler: handlers.copyWorkflow,
  });
  registry.register({
    name: WorkflowImplementedAction.PackagesExport,
    method: HttpMethod.Post,
    path: "/v1/library-packages/export",
    input: contractSchemas.PackageExport,
    output: contractSchemas.BakeryPackage,
    policy: commandPolicy,
    // An export writes nothing: it answers with the package it built.
    successStatus: 200,
    handler: handlers.exportPackage,
  });
  registry.register({
    name: WorkflowImplementedAction.PackagesImport,
    method: HttpMethod.Post,
    path: "/v1/library-packages/import",
    input: contractSchemas.PackageImport,
    output: contractSchemas.PackageImportResult,
    policy: commandPolicy,
    successStatus: 201,
    handler: handlers.importPackage,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsList,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/versions",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<WorkflowVersion>"],
    policy: queryPolicy,
    handler: handlers.listVersions,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsGet,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/versions/:versionId",
    input: contractSchemas.WorkflowVersionPath,
    output: contractSchemas.WorkflowVersion,
    policy: queryPolicy,
    handler: handlers.getVersion,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsSkills,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/versions/:versionId/skills",
    input: contractSchemas.WorkflowVersionPath,
    output: contractSchemas.WorkflowVersionSkills,
    policy: queryPolicy,
    handler: handlers.getVersionSkills,
  });
  registry.register({
    name: WorkflowImplementedAction.SeatMemoryList,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/seats/:seat/memory",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<SeatMemoryEntry>"],
    policy: queryPolicy,
    handler: handlers.listSeatMemory,
  });
  registry.register({
    name: WorkflowImplementedAction.SeatMemoryRetire,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/seats/:seat/memory/:entryId/retire",
    input: contractSchemas.Empty,
    output: contractSchemas.SeatMemoryRetired,
    policy: commandPolicy,
    successStatus: 200,
    handler: handlers.retireSeatMemory,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/versions",
    input: contractSchemas.WorkflowVersionCreate,
    output: contractSchemas.WorkflowVersion,
    policy: commandPolicy,
    handler: handlers.createVersion,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsUpdate,
    method: HttpMethod.Patch,
    path: "/v1/workflows/:id/versions/:versionId",
    input: contractSchemas.WorkflowDraftUpdate,
    output: contractSchemas.WorkflowVersion,
    policy: commandPolicy,
    handler: handlers.updateVersion,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowVersionsPublish,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/versions/:versionId/publish",
    input: contractSchemas.WorkflowVersionPublish,
    output: contractSchemas.WorkflowVersion,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.publishVersion,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowActivationsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/activations",
    input: contractSchemas.WorkflowActivationCreate,
    output: contractSchemas.Workflow,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.activate,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowsValidate,
    method: HttpMethod.Post,
    path: "/v1/workflow-validations",
    input: contractSchemas.WorkflowValidation,
    output: contractSchemas.ValidationReport,
    policy: validatePolicy,
    successStatus: 200,
    handler: handlers.validate,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowTestRunsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflow-test-runs",
    input: contractSchemas.WorkflowTestRunCreate,
    output: contractSchemas.WorkflowTestRun,
    policy: validatePolicy,
    successStatus: 200,
    handler: handlers.testRun,
  });

  registry.register({
    name: WorkflowImplementedAction.WorkflowListingsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/listings",
    input: contractSchemas.WorkflowListingCreate,
    output: contractSchemas.Workflow,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 201,
    handler: handlers.createListing,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowDefinitionProposalsGet,
    method: HttpMethod.Get,
    path: "/v1/workflow-definition-proposals/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.WorkflowDefinitionProposal,
    policy: queryPolicy,
    handler: handlers.getProposal,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowDefinitionProposalDecisionsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflow-definition-proposals/:id/decisions",
    input: contractSchemas.WorkflowDefinitionProposalDecision,
    output: contractSchemas.WorkflowDefinitionProposal,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.decideProposal,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowDraftRevisionsList,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/draft-revisions",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<WorkflowDraftRevision>"],
    policy: queryPolicy,
    handler: handlers.listDraftRevisions,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowDraftUndosCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/versions/:versionId/undo",
    input: contractSchemas.Empty,
    output: contractSchemas.WorkflowVersion,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.undoDraft,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowStartAddressesGet,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/starts/:startId/address",
    input: contractSchemas.WorkflowStartAddressGet,
    output: contractSchemas.WorkflowStartAddress,
    policy: { ...queryPolicy, access: ActionAccess.Admin },
    handler: handlers.getStartAddress,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowEditProposalsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflows/:id/edit-proposals",
    input: contractSchemas.WorkflowEditProposalCreate,
    output: contractSchemas.WorkflowEditProposal,
    policy: commandPolicy,
    successStatus: 201,
    handler: handlers.createEditProposal,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowEditProposalsList,
    method: HttpMethod.Get,
    path: "/v1/workflows/:id/edit-proposals",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<WorkflowEditProposal>"],
    policy: queryPolicy,
    handler: handlers.listEditProposals,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowEditProposalsGet,
    method: HttpMethod.Get,
    path: "/v1/workflow-edit-proposals/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.WorkflowEditProposal,
    policy: queryPolicy,
    handler: handlers.getEditProposal,
  });
  registry.register({
    name: WorkflowImplementedAction.WorkflowEditProposalDecisionsCreate,
    method: HttpMethod.Post,
    path: "/v1/workflow-edit-proposals/:id/decisions",
    input: contractSchemas.WorkflowEditProposalDecision,
    output: contractSchemas.WorkflowEditProposal,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.decideEditProposal,
  });
  // Granting an agent the publish power is a person's act (O51), so these
  // need a browser session; a token never reaches them.
  registry.register({
    name: WorkflowImplementedAction.DefinitionPublishGrantsCreate,
    method: HttpMethod.Post,
    path: "/v1/definition-publish-grants",
    input: contractSchemas.DefinitionPublishGrantCreate,
    output: contractSchemas.DefinitionPublishGrant,
    policy: { ...commandPolicy, sessionOnly: true },
    successStatus: 201,
    handler: handlers.createPublishGrant,
  });
  registry.register({
    name: WorkflowImplementedAction.DefinitionPublishGrantsDelete,
    method: HttpMethod.Delete,
    path: "/v1/definition-publish-grants/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.NoContent,
    policy: { ...commandPolicy, sessionOnly: true },
    explicitIdempotency: "key-and-if-match",
    handler: handlers.deletePublishGrant,
  });

  // Granting an agent an off-by-default power is a person's act too (O51).
  registry.register({
    name: WorkflowImplementedAction.AgentPowerGrantsCreate,
    method: HttpMethod.Post,
    path: "/v1/agent-power-grants",
    input: contractSchemas.AgentPowerGrantCreate,
    output: contractSchemas.AgentPowerGrant,
    policy: { ...commandPolicy, sessionOnly: true },
    successStatus: 201,
    handler: handlers.createAgentPowerGrant,
  });
  registry.register({
    name: WorkflowImplementedAction.AgentPowerGrantsDelete,
    method: HttpMethod.Delete,
    path: "/v1/agent-power-grants/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.NoContent,
    policy: { ...commandPolicy, sessionOnly: true },
    explicitIdempotency: "key-and-if-match",
    handler: handlers.deleteAgentPowerGrant,
  });

  assertRegisteredActions(registry);
  assertImplementedActionRegistry(registry, workflowImplementedActions);
  return registry;
}
