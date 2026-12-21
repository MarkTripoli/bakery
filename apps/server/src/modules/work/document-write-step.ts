import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { contractSchemas } from "@bakery/contracts/contracts";
import { DOCUMENT_WRITE_ACTION } from "@bakery/contracts/workflow-steps";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";

export type DocumentWriteStepDeps = Readonly<{ database: PgDatabase }>;

type StoredDocument = Readonly<{
  id: string;
  title: string;
  format: string;
  byte_count: number;
  sha256: string;
}>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

export function createDocumentWriteStepRunner(
  deps: DocumentWriteStepDeps,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.DocumentWriteInput.safeParse(request.input);
    if (!parsed.success) {
      return failed(
        "DOCUMENT_WRITE_INPUT_INVALID",
        "The write document step settings do not match what the step needs.",
      );
    }
    const input = parsed.data;
    const format = input.format ?? "markdown";
    const bytes = Buffer.byteLength(input.content, "utf8");
    const sha256 = createHash("sha256").update(input.content, "utf8").digest(
      "hex",
    );
    const stored = await withPgTransaction(deps.database, async (tx) => {
      await tx.query(
        `insert into bakery.workflow_documents
           (organization_id, run_id, step_key, iteration, title, format,
            content, byte_count, sha256)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (run_id, step_key, iteration) do nothing`,
        [
          request.organizationId,
          request.runId,
          request.stepKey,
          request.iteration,
          input.title,
          format,
          input.content,
          bytes,
          sha256,
        ],
      );
      const found = await tx.query<StoredDocument>(
        `select id, title, format, byte_count, sha256
           from bakery.workflow_documents
          where organization_id = $1 and run_id = $2 and step_key = $3
            and iteration = $4`,
        [
          request.organizationId,
          request.runId,
          request.stepKey,
          request.iteration,
        ],
      );
      return found.rows[0];
    });
    if (stored === undefined) {
      return failed(
        "DOCUMENT_WRITE_NOT_SAVED",
        "The document could not be saved for this run.",
      );
    }
    return {
      kind: "completed",
      output: {
        documentId: stored.id,
        title: stored.title,
        format: stored.format,
        bytes: Number(stored.byte_count),
        sha256: stored.sha256,
      },
    };
  }

  return {
    handles: (action) => action === DOCUMENT_WRITE_ACTION,
    run: (request) =>
      request.action === DOCUMENT_WRITE_ACTION ? run(request) : Promise.resolve(
        failed(
          "DOCUMENT_WRITE_ACTION_UNKNOWN",
          "This runner does not own that action.",
        ),
      ),
  };
}
