import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { EngineStepResult } from "../workflow-adapter/engine-steps.ts";
import { type RunEnvironment, toRunEnvironment } from "./run-environment.ts";

export type RunEnvironmentOf = (
  organizationId: string,
  runId: string,
) => Promise<RunEnvironment>;

export function postgresRunEnvironment(database: PgDatabase): RunEnvironmentOf {
  return (organizationId, runId) =>
    withPgTransaction(database, async (tx) => {
      const found = await tx.query<{ environment: string }>(
        `select environment from bakery.workflow_runs
          where organization_id = $1 and id = $2`,
        [organizationId, runId],
      );
      return toRunEnvironment(found.rows[0]?.environment);
    });
}

export function offlineRefusal(what: string): EngineStepResult {
  return {
    kind: "failed",
    code: "STEP_RUN_OFFLINE",
    message: `This run is offline, so it cannot ${what}.`,
  };
}
