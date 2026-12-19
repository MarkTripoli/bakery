import type { Context } from "hono";
import { StandardError } from "@bakery/contracts/http";
import { z } from "zod";
import {
  claimAttempt,
  type LeaseProof,
  leaseProof,
} from "../execution/attempt-claim.ts";
import {
  type ExecutionRouteOptions,
  type PgTransactionClient,
  readAttemptId,
  type WorkerIdentity,
  workerTransaction,
} from "../execution/shared.ts";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedSource,
  connectedSourceFailureRecord,
  fetchConnectedBaseBundle,
  readConnectedSource,
  reportStageFailure,
} from "./connected-source.ts";

export const BASE_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";
export const BASE_SHA_HEADER = "X-Bakery-Base-Sha";
const BASE_BUNDLE_DEADLINE_MS = 150_000;

const PinnedBaseSchema = z.object({
  repositoryId: z.string().uuid().describe(
    "Connected repository the job's admitted profile belongs to.",
  ),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/).describe(
    "Commit the job's admitted profile pins as its base.",
  ),
}).describe(
  "The part of a job's admitted repository profile that names its pinned base.",
);

function malformed(): never {
  throw new StandardError({ code: "MALFORMED_REQUEST" });
}

function unavailable(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

export function pinnedBase(
  input: unknown,
  requested?: string | null,
): { repositoryId: string; baseSha: string } {
  const profile = input !== null && typeof input === "object" &&
      !Array.isArray(input)
    ? (input as Record<string, unknown>).repositoryProfile
    : undefined;
  const parsed = PinnedBaseSchema.safeParse(profile);
  if (!parsed.success) unavailable("base_not_pinned");
  if (requested === undefined || requested === null) return parsed.data;
  const continueFrom = (input as Record<string, unknown>).continueFrom;
  if (requested === parsed.data.baseSha || requested === continueFrom) {
    return { repositoryId: parsed.data.repositoryId, baseSha: requested };
  }
  return unavailable("base_not_pinned");
}

export async function authorizeBaseBundle(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
  attemptId: string,
  proof: LeaseProof,
  connected: ConnectedRepositoryDependencies,
  signal: AbortSignal,
  requested: string | null = null,
): Promise<{ source: ConnectedSource; baseSha: string }> {
  const { attempt } = await claimAttempt({
    transaction,
    identity,
    attemptId,
    proof,
    lock: "no key update",
  });
  const job = await transaction.query<
    { status: string; cancel_requested_at: Date | null; input: unknown }
  >(
    `select status, cancel_requested_at, input from bakery.jobs
    where organization_id = $1 and id = $2`,
    [attempt.organization_id, attempt.job_id],
  );
  const row = job.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (
    row.cancel_requested_at !== null ||
    !["leased", "running"].includes(row.status)
  ) {
    throw new StandardError({ code: "CANCEL_REQUESTED" });
  }
  const pinned = pinnedBase(row.input, requested);
  const source = await readConnectedSource(transaction, connected, {
    organizationId: attempt.organization_id,
    repositoryId: pinned.repositoryId,
  }, signal);
  return { source, baseSha: pinned.baseSha };
}

export async function repositoryBaseBundleRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const attemptId = readAttemptId(context);
  if (new URL(context.req.url).search !== "") malformed();
  const proof = leaseProof(context.req.raw.headers);
  const connected = options.connectedRepositories;
  if (connected === undefined) {
    reportStageFailure(
      connectedSourceFailureRecord("configuration", null, new Uint8Array()),
    );
    unavailable("source_unreadable");
  }
  const signal = AbortSignal.timeout(BASE_BUNDLE_DEADLINE_MS);
  const read = await workerTransaction(
    options.database,
    context.req.raw.headers,
    (transaction, identity) =>
      authorizeBaseBundle(
        transaction,
        identity,
        attemptId,
        proof,
        connected,
        signal,
        context.req.raw.headers.get(BASE_SHA_HEADER),
      ),
  );
  const bundle = await fetchConnectedBaseBundle(
    read.source,
    connected,
    read.baseSha,
    signal,
  );
  return new Response(bundle, {
    status: 200,
    headers: {
      "Content-Type": BASE_BUNDLE_MEDIA_TYPE,
      "Content-Length": String(bundle.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      [BASE_SHA_HEADER]: read.baseSha,
    },
  });
}
