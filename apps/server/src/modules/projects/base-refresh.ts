import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type ConnectedRepositoryDependencies,
  findConnectedRepository,
} from "./connected-source.ts";
import { startDefaultBranchCheck } from "./onboarding.ts";

export type BaseRefreshOutcome =
  | "not_connected"
  | "not_observed"
  | "check_running"
  | "head_unknown"
  | "current"
  | "check_started"
  | "check_refused";

export type BaseRefreshSteps = {
  observedBase(): Promise<string | null>;
  checkRunning(): Promise<boolean>;
  readHead(): Promise<string | null>;
  startCheck(): Promise<void>;
};

function refusal(error: unknown): boolean {
  return error instanceof StandardError;
}

export async function refreshStaleBase(
  steps: BaseRefreshSteps,
): Promise<BaseRefreshOutcome> {
  const observed = await steps.observedBase();
  if (observed === null) return "not_observed";
  if (await steps.checkRunning()) return "check_running";
  let head: string | null;
  try {
    head = await steps.readHead();
  } catch (error) {
    if (refusal(error)) return "head_unknown";
    throw error;
  }
  if (head === null) return "head_unknown";
  if (head === observed) return "current";
  try {
    await steps.startCheck();
  } catch (error) {
    if (refusal(error)) return "check_refused";
    throw error;
  }
  return "check_started";
}

async function latestDefaultBranchBase(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<string | null> {
  const result = await transaction.query<{ base_sha: string }>(
    `select o.base_sha
       from bakery.repositories r
       join bakery.repository_profile_observations o
         on o.organization_id = r.organization_id and o.repository_id = r.id
       join bakery.repository_profiles p
         on p.organization_id = o.organization_id and p.id = o.profile_id
      where r.organization_id = $1 and r.id = $2 and r.archived_at is null
        and r.active_profile_id is not null
        and p.config->'branches'->>'base' = r.default_branch
      order by o.observed_at desc, o.id desc
      limit 1`,
    [organizationId, repositoryId],
  );
  return result.rows[0]?.base_sha ?? null;
}

async function checkInFlight(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<boolean> {
  const result = await transaction.query<{ id: string }>(
    `select o.id from bakery.repository_onboardings o
       join bakery.jobs j on j.organization_id = o.organization_id and j.id = o.job_id
      where o.organization_id = $1 and o.repository_id = $2
        and j.status not in ('completed', 'failed', 'canceled') limit 1`,
    [organizationId, repositoryId],
  );
  return result.rows.length !== 0;
}

async function inSavepoint(
  transaction: PgTransactionClient,
  work: () => Promise<void>,
): Promise<void> {
  await transaction.query("savepoint base_refresh");
  try {
    await work();
    await transaction.query("release savepoint base_refresh");
  } catch (error) {
    await transaction.query("rollback to savepoint base_refresh");
    await transaction.query("release savepoint base_refresh");
    throw error;
  }
}

export function createBaseRefresh(
  dependencies: ConnectedRepositoryDependencies,
) {
  return async (
    context: ActionContext,
    repositoryId: string,
  ): Promise<BaseRefreshOutcome> => {
    const { transaction, organizationId } = requireWorkTransaction(context);
    const source = await findConnectedRepository(
      transaction,
      organizationId,
      repositoryId,
    );
    const readToken = dependencies.readToken;
    const listBranches = dependencies.listBranches;
    if (
      source === undefined || source.connectionStatus !== "enabled" ||
      source.installationStatus !== "enabled" || readToken === null ||
      listBranches === undefined
    ) return "not_connected";
    const outcome = await refreshStaleBase({
      observedBase: () =>
        latestDefaultBranchBase(transaction, organizationId, repositoryId),
      checkRunning: () =>
        checkInFlight(transaction, organizationId, repositoryId),
      readHead: async () => {
        const branches = await listBranches(
          {
            token: await readToken(transaction, source, context.signal),
            owner: source.owner,
            name: source.name,
          },
          { query: source.defaultBranch, limit: 100 },
          context.signal,
        );
        return branches.find((branch) => branch.name === source.defaultBranch)
          ?.headSha ?? null;
      },
      startCheck: () =>
        inSavepoint(transaction, async () => {
          await startDefaultBranchCheck(context, dependencies, repositoryId);
        }),
    });
    console.info(JSON.stringify({
      component: "projects",
      event: "repository_base_refresh",
      outcome,
      repositoryId,
      requestId: context.requestId,
      traceId: context.traceId,
    }));
    return outcome;
  };
}

export type BaseRefresh = ReturnType<typeof createBaseRefresh>;
