import { contractSchemas } from "@bakery/contracts/contracts";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import { createTranslator } from "@bakery/i18n";
import { type RefusalReason, settleTaskTarget } from "./task-targets.ts";

export const ARTIFACT_PUBLISH_ACTION = "artifact.publish";
const translate = createTranslator({ locale: "en", surface: "server" });

const REFUSAL_COPY: Readonly<
  Record<
    RefusalReason,
    Readonly<{ code: string; key: Parameters<typeof translate>[0] }>
  >
> = {
  not_approved_by_person: {
    code: "PUBLISH_NOT_APPROVED_BY_PERSON",
    key: "tasks.publish.notApprovedByPerson",
  },
  approver_inactive: {
    code: "PUBLISH_APPROVER_INACTIVE",
    key: "tasks.publish.approverInactive",
  },
  approver_cannot_see_task: {
    code: "PUBLISH_APPROVER_CANNOT_SEE_TASK",
    key: "tasks.publish.approverCannotSeeTask",
  },
  approver_cannot_save: {
    code: "ARTIFACT_PUBLISH_APPROVER_CANNOT_SAVE",
    key: "tasks.publish.approverCannotSave",
  },
};

export const PUBLISH_REFUSAL_CODES: readonly string[] = Object.values(
  REFUSAL_COPY,
).map((copy) => copy.code);

export function publishRefusal(
  reason: RefusalReason,
  approver: string | null,
): Readonly<{ code: string; message: string }> {
  const copy = REFUSAL_COPY[reason];
  return {
    code: copy.code,
    message: translate(copy.key, {
      approver: approver ?? translate("tasks.publish.unnamedApprover"),
    }),
  };
}

type StoredVersion = Readonly<{
  artifact_id: string;
  task_id: string;
  sha256: string;
  publication_status?: string;
}>;

type Reference = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

function referenceOf(value: unknown): Reference | null {
  if (typeof value !== "object" || value === null) return null;
  const { artifactId, versionId, sha256 } = value as Record<string, unknown>;
  return typeof artifactId === "string" && typeof versionId === "string" &&
      typeof sha256 === "string"
    ? { artifactId, versionId, sha256 }
    : null;
}

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

export function judgePublication(
  taskId: string,
  reference: Reference,
  stored: StoredVersion | undefined,
): EngineStepResult {
  if (stored === undefined) {
    return failed(
      "PUBLISH_ARTIFACT_UNKNOWN",
      "No such artifact version exists in this organization.",
    );
  }
  if (
    stored.artifact_id !== reference.artifactId ||
    stored.sha256 !== reference.sha256
  ) {
    return failed(
      "PUBLISH_ARTIFACT_MISMATCH",
      "The reference does not match the stored version: its artifact or digest differs.",
    );
  }
  if (stored.task_id !== taskId) {
    return failed(
      "PUBLISH_ARTIFACT_OTHER_WORK_ITEM",
      "The version belongs to another work item, so this run cannot publish it.",
    );
  }
  if (
    stored.publication_status !== undefined &&
    stored.publication_status !== "current"
  ) {
    return failed(
      "PUBLISH_ARTIFACT_NOT_CURRENT",
      "The version is not current: its checks refused it or have not answered yet.",
    );
  }
  return { kind: "completed", output: { artifact: reference } };
}

export function createArtifactPublishStepRunner(
  deps: Readonly<{ database: PgDatabase; blobStore?: OrganizationBlobStore }>,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.ArtifactPublishInput.safeParse(
      request.input,
    );
    const reference = parsed.success ? referenceOf(parsed.data.artifact) : null;
    if (reference === null) {
      return failed(
        "PUBLISH_INPUT_INVALID",
        "The step input does not match the publish contract.",
      );
    }
    const stored = await withPgTransaction(deps.database, async (tx) => {
      const found = await tx.query<StoredVersion>(
        `select artifact_id, task_id, sha256, publication_status
           from bakery.artifact_versions
          where organization_id = $1 and id = $2`,
        [request.organizationId, reference.versionId],
      );
      return found.rows[0];
    });
    const judged = judgePublication(request.taskId, reference, stored);
    if (judged.kind !== "completed") return judged;
    const publication = await withPgTransaction(
      deps.database,
      (tx) =>
        settleTaskTarget(tx, {
          organizationId: request.organizationId,
          taskId: request.taskId,
          runId: request.runId,
          traceId: request.traceId,
          resultVersionId: reference.versionId,
          blobStore: deps.blobStore,
        }),
    );
    if (publication.kind === "refused") {
      const refusal = publishRefusal(publication.reason, publication.approver);
      return failed(refusal.code, refusal.message);
    }
    if (publication.kind === "not_current") {
      return failed(
        "PUBLISH_ARTIFACT_NOT_CURRENT",
        "The approved version was withdrawn or purged, so nothing was published.",
      );
    }
    return publication.kind === "published"
      ? { kind: "completed", output: { artifact: publication.document } }
      : judged;
  }

  return {
    handles: (action) => action === ARTIFACT_PUBLISH_ACTION,
    run(request) {
      if (request.action !== ARTIFACT_PUBLISH_ACTION) {
        return Promise.resolve(
          failed(
            "PUBLISH_ACTION_UNKNOWN",
            "This runner does not own that action.",
          ),
        );
      }
      return run(request);
    },
  };
}
