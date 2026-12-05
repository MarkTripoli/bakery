import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import { readBlobBytes } from "./reads.ts";
import { seatsOfSnapshot, writeSeatMemory } from "./seat-memory.ts";

export const MEMORY_PROMOTE_ACTION = "memory.promote";

const SOURCE_REVISION_MAX_LENGTH = 256;

type PromoteInput = Readonly<{
  reference: Readonly<
    { artifactId: string; versionId: string; sha256: string }
  >;
  sourceRevision: string;
  seat: string | undefined;
}>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

export function readPromoteInput(value: unknown): PromoteInput | null {
  if (typeof value !== "object" || value === null) return null;
  const { artifact, sourceRevision, seat } = value as Record<string, unknown>;
  if (typeof artifact !== "object" || artifact === null) return null;
  const { artifactId, versionId, sha256 } = artifact as Record<
    string,
    unknown
  >;
  if (
    typeof artifactId !== "string" || typeof versionId !== "string" ||
    typeof sha256 !== "string" || typeof sourceRevision !== "string" ||
    sourceRevision.trim() === "" ||
    sourceRevision.length > SOURCE_REVISION_MAX_LENGTH ||
    (seat !== undefined && typeof seat !== "string")
  ) {
    return null;
  }
  return {
    reference: { artifactId, versionId, sha256 },
    sourceRevision,
    seat,
  };
}

export function createMemoryPromoteStepRunner(
  deps: Readonly<{ database: PgDatabase; blobStore?: OrganizationBlobStore }>,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const input = readPromoteInput(request.input);
    if (input === null) {
      return failed(
        "MEMORY_INPUT_INVALID",
        "The step input does not match the memory.promote contract.",
      );
    }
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
        reference: input.reference,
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
