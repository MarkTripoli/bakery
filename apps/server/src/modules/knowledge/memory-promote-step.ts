import { contractSchemas } from "@bakery/contracts/contracts";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import { referenceOf } from "../work/artifact-publish-step.ts";
import { readBlobBytes } from "./reads.ts";
import { seatsOfSnapshot, writeSeatMemory } from "./seat-memory.ts";

export const MEMORY_PROMOTE_ACTION = "memory.promote";

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

export function createMemoryPromoteStepRunner(
  deps: Readonly<{ database: PgDatabase; blobStore?: OrganizationBlobStore }>,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.MemoryPromoteInput.safeParse(request.input);
    const reference = parsed.success ? referenceOf(parsed.data.artifact) : null;
    if (!parsed.success || reference === null) {
      return failed(
        "MEMORY_INPUT_INVALID",
        "The step input does not match the memory.promote contract.",
      );
    }
    const input = parsed.data;
    const store = deps.blobStore;
    return await withPgTransaction(deps.database, async (transaction) => {
      const found = await transaction.query<{
        workflowId: string;
        snapshot: unknown;
      }>(
        `select version.workflow_id as "workflowId", run.snapshot
           from bakery.workflow_runs run
           join bakery.workflow_versions version
             on version.organization_id = run.organization_id
            and version.id = run.workflow_version_id
          where run.organization_id = $1 and run.id = $2`,
        [request.organizationId, request.runId],
      );
      const run = found.rows[0];
      if (run === undefined) {
        return failed("MEMORY_RUN_UNKNOWN", "The run no longer exists.");
      }
      if (input.seat === undefined) {
        return failed(
          "MEMORY_SEAT_REQUIRED",
          "The promotion names no seat, so there is no memory to write it into.",
        );
      }
      const written = await writeSeatMemory(transaction, {
        organizationId: request.organizationId,
        workflowId: run.workflowId,
        seat: input.seat,
        seats: seatsOfSnapshot(run.snapshot),
        reference,
        sourceRevision: input.sourceRevision,
        taskId: request.taskId,
        promotedByRunId: request.runId,
        promotedByStepKey: request.stepKey,
        ...(store
          ? {
            readBlob: (organizationId, blob) =>
              readBlobBytes(store, organizationId, blob),
          }
          : {}),
      });
      return written.kind === "refused"
        ? failed(written.code, written.message)
        : {
          kind: "completed",
          output: { memoryId: written.entryId, status: "promoted" },
        };
    });
  }

  return {
    handles: (action) => action === MEMORY_PROMOTE_ACTION,
    run(request) {
      if (request.action !== MEMORY_PROMOTE_ACTION) {
        return Promise.resolve(
          failed(
            "MEMORY_ACTION_UNKNOWN",
            "This runner does not own that action.",
          ),
        );
      }
      return run(request);
    },
  };
}
