import { z } from "zod";
import {
  type ActionAuthorityRunner,
  type ActionContext,
  ActionKind,
  ActionRegistry,
  assertRegisteredActions,
  type CommandRunner,
  HttpMethod,
  TransactionIsolation,
} from "@bakery/contracts/action-registry";
import {
  assertImplementedActionRegistry,
  TaskImplementedAction,
  taskImplementedActions,
} from "@bakery/contracts/implemented-actions";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "@bakery/contracts/contracts";

export type TaskActionHandlers = {
  list: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.TaskCursorQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<Task>"]>
    | Promise<z.output<typeof contractSchemas["Page<Task>"]>>;
  get: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.Task>
    | Promise<z.output<typeof contractSchemas.Task>>;
  create: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.TaskCreate>,
  ) =>
    | z.output<typeof contractSchemas.Task>
    | Promise<z.output<typeof contractSchemas.Task>>;
  update: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.TaskUpdate>,
  ) =>
    | z.output<typeof contractSchemas.Task>
    | Promise<z.output<typeof contractSchemas.Task>>;
  createDependency: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.TaskDependencyCreate>,
  ) =>
    | z.output<typeof contractSchemas.TaskDependency>
    | Promise<z.output<typeof contractSchemas.TaskDependency>>;
  deleteDependency: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.DependencyPath>,
  ) =>
    | z.output<typeof contractSchemas.NoContent>
    | Promise<z.output<typeof contractSchemas.NoContent>>;
  targetGet: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.TaskTarget>
    | Promise<z.output<typeof contractSchemas.TaskTarget>>;
  targetSave: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.TaskTargetSave>,
  ) =>
    | z.output<typeof contractSchemas.TaskTarget>
    | Promise<z.output<typeof contractSchemas.TaskTarget>>;
  modelsList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.TaskModelList>
    | Promise<z.output<typeof contractSchemas.TaskModelList>>;
  transcriptList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<TaskTranscriptItem>"]>
    | Promise<z.output<typeof contractSchemas["Page<TaskTranscriptItem>"]>>;
  previewGet: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.PreviewStart>
    | Promise<z.output<typeof contractSchemas.PreviewStart>>;
  previewStart: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.PreviewStart>
    | Promise<z.output<typeof contractSchemas.PreviewStart>>;
  previewStop: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.PreviewStart>
    | Promise<z.output<typeof contractSchemas.PreviewStart>>;
  simulatorGet: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.SimulatorOverview>
    | Promise<z.output<typeof contractSchemas.SimulatorOverview>>;
  simulatorStart: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.SimulatorOverview>
    | Promise<z.output<typeof contractSchemas.SimulatorOverview>>;
  simulatorStop: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.SimulatorOverview>
    | Promise<z.output<typeof contractSchemas.SimulatorOverview>>;
  simulatorInput: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.SimulatorInput>,
  ) =>
    | z.output<typeof contractSchemas.SimulatorInputResult>
    | Promise<z.output<typeof contractSchemas.SimulatorInputResult>>;
  referencesResolve: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.ReferenceResolve>,
  ) =>
    | z.output<typeof contractSchemas.ReferenceResolution>
    | Promise<z.output<typeof contractSchemas.ReferenceResolution>>;
  referencesSearch: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.ReferenceSearchQuery>,
  ) =>
    | z.output<typeof contractSchemas.ReferenceSearchResults>
    | Promise<z.output<typeof contractSchemas.ReferenceSearchResults>>;
  referencesList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.TaskReferenceList>
    | Promise<z.output<typeof contractSchemas.TaskReferenceList>>;
  runsCreate: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.RunCreate>,
  ) =>
    | z.output<typeof contractSchemas.Run>
    | Promise<z.output<typeof contractSchemas.Run>>;
  runsCreatePrepare?: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.RunCreate>,
  ) => Promise<
    (() => Promise<Readonly<Record<string, unknown>> | undefined>) | undefined
  >;
  runsList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<Run>"]>
    | Promise<z.output<typeof contractSchemas["Page<Run>"]>>;
  runsGet: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) =>
    | z.output<typeof contractSchemas.Run>
    | Promise<z.output<typeof contractSchemas.Run>>;
  runActivityList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<RunActivityEntry>"]>
    | Promise<z.output<typeof contractSchemas["Page<RunActivityEntry>"]>>;
  runStepsList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<RunStep>"]>
    | Promise<z.output<typeof contractSchemas["Page<RunStep>"]>>;
  workflowPresetsList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.WorkflowPresetsListQuery>,
  ) =>
    | z.output<typeof contractSchemas["Page<WorkflowPreset>"]>
    | Promise<z.output<typeof contractSchemas["Page<WorkflowPreset>"]>>;
  sync: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.SyncQuery>,
  ) =>
    | z.output<typeof contractSchemas.SyncSnapshot>
    | Promise<z.output<typeof contractSchemas.SyncSnapshot>>;
  usageList: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.UsageQuery>,
  ) =>
    | z.output<typeof contractSchemas.UsageSummary>
    | Promise<z.output<typeof contractSchemas.UsageSummary>>;
};
/** The task routes are deliberately registered individually; there is no generic execute route. */
export function createTaskActionRegistry(
  handlers: TaskActionHandlers,
  options: {
    authorityRunner?: ActionAuthorityRunner;
    commandRunner?: CommandRunner;
  } = {},
): ActionRegistry {
  const registry = new ActionRegistry(
    options.authorityRunner,
    options.commandRunner,
  );
  const policy = {
    type: ActionKind.Query,
    access: ActionAccess.Developer,
    organizationContext: OrganizationContextPolicy.RequiredAuthenticatedContext,
  };
  const installationPolicy = {
    type: ActionKind.Query,
    access: ActionAccess.InstallationAdministrator,
    organizationContext:
      OrganizationContextPolicy.InstallationAdministratorScope,
  } as const;
  const commandPolicy = {
    ...policy,
    type: ActionKind.Command,
    organizationContext: OrganizationContextPolicy.RequiredAuthenticatedContext,
  } as const;
  registry.register({
    name: TaskImplementedAction.TasksList,
    method: HttpMethod.Get,
    path: "/v1/tasks",
    input: contractSchemas.TaskCursorQuery,
    output: contractSchemas["Page<Task>"],
    policy,
    handler: handlers.list,
  });
  registry.register({
    name: TaskImplementedAction.TasksGet,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.Task,
    policy,
    handler: handlers.get,
  });
  registry.register({
    name: TaskImplementedAction.TasksCreate,
    method: HttpMethod.Post,
    path: "/v1/tasks",
    input: contractSchemas.TaskCreate,
    output: contractSchemas.Task,
    policy: commandPolicy,
    handler: handlers.create,
  });
  registry.register({
    name: TaskImplementedAction.TasksUpdate,
    method: HttpMethod.Patch,
    path: "/v1/tasks/:id",
    input: contractSchemas.TaskUpdate,
    output: contractSchemas.Task,
    policy: commandPolicy,
    handler: handlers.update,
  });
  registry.register({
    name: TaskImplementedAction.TaskDependenciesCreate,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/dependencies",
    input: contractSchemas.TaskDependencyCreate,
    output: contractSchemas.TaskDependency,
    policy: commandPolicy,
    handler: handlers.createDependency,
  });
  registry.register({
    name: TaskImplementedAction.TaskDependenciesDelete,
    method: HttpMethod.Delete,
    path: "/v1/tasks/:id/dependencies/:dependencyId",
    input: contractSchemas.DependencyPath,
    output: contractSchemas.NoContent,
    policy: commandPolicy,
    handler: handlers.deleteDependency,
    naturalIdempotency: true,
  });
  registry.register({
    name: TaskImplementedAction.TaskTargetsGet,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/target",
    input: contractSchemas.IdPath,
    output: contractSchemas.TaskTarget,
    policy,
    handler: handlers.targetGet,
  });
  registry.register({
    name: TaskImplementedAction.TaskTargetsSave,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/target/save",
    input: contractSchemas.TaskTargetSave,
    output: contractSchemas.TaskTarget,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.targetSave,
  });
  registry.register({
    name: TaskImplementedAction.TaskModelsList,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/models",
    input: contractSchemas.IdPath,
    output: contractSchemas.TaskModelList,
    policy,
    handler: handlers.modelsList,
  });
  registry.register({
    name: TaskImplementedAction.TasksTranscript,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/transcript",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<TaskTranscriptItem>"],
    policy,
    transactionIsolation: TransactionIsolation.RepeatableRead,
    handler: handlers.transcriptList,
  });
  registry.register({
    name: TaskImplementedAction.TaskPreviewGet,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/preview",
    input: contractSchemas.IdPath,
    output: contractSchemas.PreviewStart,
    policy,
    handler: handlers.previewGet,
  });
  registry.register({
    name: TaskImplementedAction.TaskPreviewStart,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/preview/start",
    input: contractSchemas.IdPath,
    output: contractSchemas.PreviewStart,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.previewStart,
  });
  registry.register({
    name: TaskImplementedAction.TaskPreviewStop,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/preview/stop",
    input: contractSchemas.IdPath,
    output: contractSchemas.PreviewStart,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.previewStop,
  });
  registry.register({
    name: TaskImplementedAction.TaskSimulatorGet,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/simulator",
    input: contractSchemas.IdPath,
    output: contractSchemas.SimulatorOverview,
    policy,
    handler: handlers.simulatorGet,
  });
  registry.register({
    name: TaskImplementedAction.TaskSimulatorStart,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/simulator/start",
    input: contractSchemas.IdPath,
    output: contractSchemas.SimulatorOverview,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.simulatorStart,
  });
  registry.register({
    name: TaskImplementedAction.TaskSimulatorStop,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/simulator/stop",
    input: contractSchemas.IdPath,
    output: contractSchemas.SimulatorOverview,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.simulatorStop,
  });
  registry.register({
    name: TaskImplementedAction.TaskSimulatorInput,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/simulator/input",
    input: contractSchemas.SimulatorInput,
    output: contractSchemas.SimulatorInputResult,
    successStatus: 200,
    policy: commandPolicy,
    handler: handlers.simulatorInput,
  });
  registry.register({
    name: TaskImplementedAction.ReferencesResolve,
    method: HttpMethod.Post,
    path: "/v1/references/resolve",
    input: contractSchemas.ReferenceResolve,
    output: contractSchemas.ReferenceResolution,
    successStatus: 200,
    policy,
    handler: handlers.referencesResolve,
  });
  registry.register({
    name: TaskImplementedAction.ReferencesSearch,
    method: HttpMethod.Get,
    path: "/v1/references/search",
    input: contractSchemas.ReferenceSearchQuery,
    output: contractSchemas.ReferenceSearchResults,
    policy,
    handler: handlers.referencesSearch,
  });
  registry.register({
    name: TaskImplementedAction.TaskReferencesList,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/references",
    input: contractSchemas.IdPath,
    output: contractSchemas.TaskReferenceList,
    policy,
    handler: handlers.referencesList,
  });
  registry.register({
    name: TaskImplementedAction.RunsCreate,
    method: HttpMethod.Post,
    path: "/v1/tasks/:id/runs",
    input: contractSchemas.RunCreate,
    output: contractSchemas.Run,
    policy: commandPolicy,
    prepare: handlers.runsCreatePrepare,
    handler: handlers.runsCreate,
  });
  registry.register({
    name: TaskImplementedAction.RunsList,
    method: HttpMethod.Get,
    path: "/v1/tasks/:id/runs",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<Run>"],
    policy,
    handler: handlers.runsList,
  });
  registry.register({
    name: TaskImplementedAction.RunsGet,
    method: HttpMethod.Get,
    path: "/v1/runs/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.Run,
    policy,
    handler: handlers.runsGet,
  });
  registry.register({
    name: TaskImplementedAction.RunActivityList,
    method: HttpMethod.Get,
    path: "/v1/runs/:id/activity",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<RunActivityEntry>"],
    policy,
    transactionIsolation: TransactionIsolation.RepeatableRead,
    handler: handlers.runActivityList,
  });
  registry.register({
    name: TaskImplementedAction.RunStepsList,
    method: HttpMethod.Get,
    path: "/v1/runs/:id/steps",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<RunStep>"],
    policy,
    transactionIsolation: TransactionIsolation.RepeatableRead,
    handler: handlers.runStepsList,
  });
  registry.register({
    name: TaskImplementedAction.WorkflowPresetsList,
    method: HttpMethod.Get,
    path: "/v1/workflow-presets",
    input: contractSchemas.WorkflowPresetsListQuery,
    output: contractSchemas["Page<WorkflowPreset>"],
    policy,
    handler: handlers.workflowPresetsList,
  });
  registry.register({
    name: TaskImplementedAction.SyncSnapshot,
    method: HttpMethod.Get,
    path: "/v1/sync",
    input: contractSchemas.SyncQuery,
    output: contractSchemas.SyncSnapshot,
    policy,
    transactionIsolation: TransactionIsolation.RepeatableRead,
    handler: handlers.sync,
  });
  registry.register({
    name: TaskImplementedAction.UsageList,
    method: HttpMethod.Get,
    path: "/v1/usage",
    input: contractSchemas.UsageQuery,
    output: contractSchemas.UsageSummary,
    policy: installationPolicy,
    transactionIsolation: TransactionIsolation.RepeatableRead,
    handler: handlers.usageList,
  });
  assertImplementedActionRegistry(registry, taskImplementedActions);
  assertRegisteredActions(registry);
  return registry;
}
