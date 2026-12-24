export { createTaskCommand, updateTaskCommand } from "./postgres.ts";
export { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
export { workBakeryMigrationSource } from "./migrations.ts";
export { createTicketRoutes } from "./ticket-routes.ts";
export { createGroupRoutes } from "./group-routes.ts";
export { createNotificationRoutes } from "./notification-routes.ts";
export { createRunRequestRoutes } from "./run-request-routes.ts";
export { registerNotificationProjection } from "./notification-projection.ts";

import { createTaskCommand, updateTaskCommand } from "./postgres.ts";
import { createRunCommand, prepareRunBaseRefresh } from "./run-command.ts";
import { defaultStorageConnections } from "../knowledge/storage-connections.ts";
import { withAgentSpawnChecks, withAgentTaskChecks } from "./agent-spawn.ts";
import { DEFAULT_AGENT_SPAWN } from "@bakery/config";
import {
  createTaskDependencyCommand,
  deleteTaskDependencyCommand,
} from "./dependency-command.ts";
import { createTaskQueryHandlers } from "./task-query.ts";
import { createRunQueryHandlers } from "./run-query.ts";
import { createSyncQueryHandler } from "./sync-query.ts";
import { createUsageQueryHandlers } from "./usage.ts";
import { createWorkflowPresetHandlers } from "./workflow-presets.ts";
import type { AgentSpawnConfig, BudgetRuntimeConfig } from "@bakery/config";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { createReferenceSearchHandler } from "./reference-search.ts";
import type { TrackerReaders } from "./reference-reader.ts";
import type { RunStartBase } from "../projects/base-refresh.ts";
import type { ConnectedRepositoryDependencies } from "../projects/connected-source.ts";
import { readTaskTarget, saveTaskTarget } from "./task-targets.ts";
import { listTaskModels } from "./task-models.ts";
import { createTaskTranscriptHandler } from "../conversation/transcript.ts";
import {
  readTaskPreview,
  startTaskPreview,
  stopTaskPreview,
} from "./task-preview.ts";
import {
  inputTaskSimulator,
  readTaskSimulator,
  startTaskSimulator,
  stopTaskSimulator,
} from "./task-simulator.ts";
import {
  listTaskReferences,
  resolveReferences,
  withTaskReferences,
} from "./task-references.ts";
export function createWorkTaskHandlers(
  secret: string,
  options: {
    budget?: BudgetRuntimeConfig;
    agentSpawn?: AgentSpawnConfig;
    storageLocalRoot?: string;
    blobStore?: OrganizationBlobStore;
    trackerReaders?: TrackerReaders;
    runStartBase?: RunStartBase;
    connectedRepositories?: ConnectedRepositoryDependencies;
  } = {},
) {
  return {
    ...createWorkflowPresetHandlers(options),
    ...createTaskQueryHandlers(secret),
    ...createRunQueryHandlers(secret),
    ...createUsageQueryHandlers(),
    create: withTaskReferences(withAgentTaskChecks(createTaskCommand)),
    referencesResolve: resolveReferences,
    referencesList: listTaskReferences,
    referencesSearch: createReferenceSearchHandler(
      secret,
      options.trackerReaders,
    ),
    update: updateTaskCommand,
    createDependency: createTaskDependencyCommand,
    deleteDependency: deleteTaskDependencyCommand,
    runsCreate: withAgentSpawnChecks(
      (
        context: Parameters<typeof createRunCommand>[0],
        input: Parameters<typeof createRunCommand>[1],
      ) =>
        createRunCommand(context, input, {
          storageConnections: defaultStorageConnections({
            storageLocalRoot: options.storageLocalRoot,
          }),
          blobStore: options.blobStore,
        }),
      options.agentSpawn ?? DEFAULT_AGENT_SPAWN,
    ),
    ...runsCreatePrepare(options.runStartBase, options.connectedRepositories),
    previewGet: readTaskPreview,
    previewStart: startTaskPreview,
    previewStop: stopTaskPreview,
    simulatorGet: readTaskSimulator,
    simulatorStart: startTaskSimulator,
    simulatorStop: stopTaskSimulator,
    simulatorInput: inputTaskSimulator,
    targetGet: readTaskTarget,
    targetSave: (
      context: Parameters<typeof saveTaskTarget>[0],
      input: Parameters<typeof saveTaskTarget>[1],
    ) => saveTaskTarget(context, input, options.blobStore),
    modelsList: listTaskModels,
    transcriptList: createTaskTranscriptHandler(secret),
    sync: createSyncQueryHandler(secret),
  };
}

function runsCreatePrepare(
  runStartBase: RunStartBase | undefined,
  connected: ConnectedRepositoryDependencies | undefined,
) {
  if (runStartBase === undefined && connected === undefined) return {};
  return {
    runsCreatePrepare: (
      context: Parameters<typeof prepareRunBaseRefresh>[0],
      input: Parameters<typeof prepareRunBaseRefresh>[1],
    ) =>
      prepareRunBaseRefresh(
        context,
        input,
        runStartBase,
        undefined,
        connected,
      ),
  };
}
