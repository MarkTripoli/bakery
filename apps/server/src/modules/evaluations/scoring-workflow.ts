import type { Inngest } from "inngest";
import { INNGEST_EVENT_DEFINITIONS } from "@bakery/contracts/events";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { type ModelScoreDispatch, scoreBatchChunk } from "./store.ts";

export const EVALUATION_SCORING_FUNCTION_ID = "bakery-evaluation-scoring";
const EVALUATION_SCORING_EVENT =
  INNGEST_EVENT_DEFINITIONS["evaluation.batch.run_requested"].name;
const MAX_SCORING_CHUNKS = 1000;

export type EvaluationScoringRequest = Readonly<{
  organizationId: string;
  batchId: string;
}>;

function scoringRequest(data: unknown): EvaluationScoringRequest | null {
  if (!data || typeof data !== "object") return null;
  const record = data as {
    organizationId?: unknown;
    payload?: { batchId?: unknown };
  };
  const batchId = record.payload?.batchId;
  if (
    typeof record.organizationId !== "string" || typeof batchId !== "string"
  ) return null;
  return { organizationId: record.organizationId, batchId };
}

export function scoreEvaluationChunk(
  database: PgDatabase,
  request: EvaluationScoringRequest,
  blobStore?: OrganizationBlobStore,
  dispatch: ModelScoreDispatch = {},
) {
  return withPgTransaction(
    database,
    (transaction) =>
      scoreBatchChunk(
        transaction,
        request.organizationId,
        request.batchId,
        blobStore,
        dispatch,
      ),
  );
}

async function scoreInChunks(
  scoreChunk: (chunk: number) => Promise<{ done: boolean; settled: number }>,
): Promise<{ chunks: number; settled: number }> {
  let settled = 0;
  for (let chunk = 1; chunk <= MAX_SCORING_CHUNKS; chunk++) {
    const scored = await scoreChunk(chunk);
    settled += scored.settled;
    if (scored.done) return { chunks: chunk, settled };
  }
  throw new Error("EVALUATION_SCORING_UNFINISHED");
}

export function scoreEvaluationBatch(
  database: PgDatabase,
  request: EvaluationScoringRequest,
  blobStore?: OrganizationBlobStore,
  dispatch: ModelScoreDispatch = {},
): Promise<{ chunks: number; settled: number }> {
  return scoreInChunks(() =>
    scoreEvaluationChunk(database, request, blobStore, dispatch)
  );
}

export function createEvaluationScoringWorkflow(
  options: Readonly<{
    client: Inngest;
    database: PgDatabase;
    blobStore?: OrganizationBlobStore;
    dispatch?: ModelScoreDispatch;
  }>,
) {
  return options.client.createFunction(
    {
      id: EVALUATION_SCORING_FUNCTION_ID,
      retries: 5,
      concurrency: [{ key: "event.data.payload.batchId", limit: 1 }],
      triggers: [{ event: EVALUATION_SCORING_EVENT }],
    },
    async ({ event, step }) => {
      const request = scoringRequest(event.data);
      if (!request) return { kind: "ignored" as const };
      const { settled } = await scoreInChunks((chunk) =>
        step.run(
          `score-evaluation-batch-${request.batchId}-${chunk}`,
          () =>
            scoreEvaluationChunk(
              options.database,
              request,
              options.blobStore,
              options.dispatch,
            ),
        )
      );
      return { kind: "scored" as const, batchId: request.batchId, settled };
    },
  );
}
