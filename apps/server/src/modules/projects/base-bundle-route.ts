import type { Context } from "hono";
import { StandardError } from "@bakery/contracts/http";
import { z } from "zod";
import { assertActiveLease, lockAttempt } from "../execution/events.ts";
import {
  assertAttemptMutationSession,
  type ExecutionRouteOptions,
  type PgTransactionClient,
  readAttemptId,
  sha256Hex,
  type WorkerIdentity,
  workerTransaction,
} from "../execution/shared.ts";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedSource,
  fetchConnectedBaseBundle,
  readConnectedSource,
} from "./connected-source.ts";

export const BASE_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";
export const BASE_SHA_HEADER = "X-Bakery-Base-Sha";
const BASE_BUNDLE_DEADLINE_MS = 150_000;
const POSITIVE = /^[1-9][0-9]{0,19}$/;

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

export type LeaseHeaders = {
  token: string;
  fence: string;
  sessionId: string;
  generation: string;
};

export function leaseHeaders(headers: Headers): LeaseHeaders {
  const token = headers.get("X-Worker-Lease-Token");
  const fence = headers.get("X-Worker-Fence");
  const sessionId = headers.get("X-Worker-Session-Id");
  const generation = headers.get("X-Worker-Session-Generation");
  if (
    !token || token.length > 512 || !fence || !generation || !sessionId ||
    !POSITIVE.test(fence) || !POSITIVE.test(generation)
  ) malformed();
  return { token, fence, sessionId, generation };
}

export function pinnedBase(
  input: unknown,
): { repositoryId: string; baseSha: string } {
  const profile = input !== null && typeof input === "object" &&
      !Array.isArray(input)
    ? (input as Record<string, unknown>).repositoryProfile
    : undefined;
  const parsed = PinnedBaseSchema.safeParse(profile);
  if (!parsed.success) unavailable("base_not_pinned");
  return parsed.data;
}

export async function authorizeBaseBundle(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
  attemptId: string,
  lease: LeaseHeaders,
  connected: ConnectedRepositoryDependencies,
  signal: AbortSignal,
): Promise<{ source: ConnectedSource; baseSha: string }> {
  const attempt = await lockAttempt(
    transaction,
    identity,
    attemptId,
    "no key update",
  );
  assertAttemptMutationSession(
    identity.host,
    attempt,
    lease.sessionId,
    lease.generation,
  );
  assertActiveLease(
    attempt,
    identity,
    await sha256Hex(lease.token),
    lease.fence,
  );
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
  const pinned = pinnedBase(row.input);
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
  const lease = leaseHeaders(context.req.raw.headers);
  const connected = options.connectedRepositories;
  if (connected === undefined) unavailable("source_unreadable");
  const signal = AbortSignal.timeout(BASE_BUNDLE_DEADLINE_MS);
  const read = await workerTransaction(
    options.database,
    context.req.raw.headers,
    (transaction, identity) =>
      authorizeBaseBundle(
        transaction,
        identity,
        attemptId,
        lease,
        connected,
        signal,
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
