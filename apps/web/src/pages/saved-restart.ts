import type { RunCreate } from "../api/client.ts";

export type RestartSettings = Readonly<{
  presetId: string | undefined;
  budgetLimitUsd: string;
  agentId?: string;
  workflowId?: string;
  runId?: string;
  workflowName?: string;
}>;

export type SavedRestart = Readonly<{
  runId: string;
  workflowId: string;
  workflowName: string | undefined;
  agentId: string;
}>;

export function savedRestartOf(
  restart: RestartSettings | undefined,
): SavedRestart | null {
  if (restart === undefined || restart.presetId !== undefined) return null;
  const { runId, workflowId, workflowName, agentId } = restart;
  return runId === undefined || workflowId === undefined ||
      agentId === undefined
    ? null
    : { runId, workflowId, workflowName, agentId };
}

export function savedRestartRun(
  saved: SavedRestart,
  settings: Readonly<{
    profileId: string | null;
    budgetLimitUsd: string | undefined;
    approval?: Pick<RunCreate, "approvalId" | "workerHostId">;
  }>,
): RunCreate {
  return {
    workflowId: saved.workflowId,
    restartOfRunId: saved.runId,
    ...(settings.profileId === null
      ? { executionMode: "cloud_only" }
      : {
        repositoryProfileId: settings.profileId,
        executionMode: "repository",
      }),
    ...(settings.budgetLimitUsd === undefined
      ? {}
      : { budgetLimitUsd: settings.budgetLimitUsd }),
    ...settings.approval,
    agentId: saved.agentId,
  };
}
