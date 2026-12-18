import {
  organizationId as toOrganizationId,
  principalId as toPrincipalId,
  PrincipalType,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "@bakery/persistence";
import type { AuthorizedActionContext } from "../auth/application/authority.ts";
import { BAKERY_PRINCIPAL_ID } from "../catalog/bakery-principal.ts";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedRepositoryRow,
  findConnectedRepository,
} from "./connected-source.ts";
import { startDefaultBranchCheck } from "./onboarding.ts";

export const BRANCH_HEAD_TIMEOUT_MS = 3_000;
export const BASE_REFRESH_INTERVAL_MS = 30_000;
const BASE_REFRESH_BATCH = 50;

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

export type Transact = <T>(
  work: (transaction: PgTransactionClient) => Promise<T>,
) => Promise<T>;

export type BaseRefreshDependencies = {
  transact: Transact;
  connected: ConnectedRepositoryDependencies;
  headTimeoutMs?: number;
};

export type RepositoryScope = {
  organizationId: string;
  repositoryId: string;
};

function systemContext(
  transaction: PgTransactionClient,
  scope: RepositoryScope,
  signal: AbortSignal,
): AuthorizedActionContext {
  const id = crypto.randomUUID();
  const subject = {
    principalId: toPrincipalId(BAKERY_PRINCIPAL_ID),
    principalType: PrincipalType.Service,
    displayName: "Bakery",
  };
  return {
    request: new Request("https://internal.invalid/repository-base-refresh"),
    params: { id: scope.repositoryId },
    signal,
    requestId: id,
    traceId: id,
    principal: subject,
    authority: {
      subject,
      organizationId: toOrganizationId(scope.organizationId),
      capabilities: [],
    },
    transaction,
  };
}

type Prepared = {
  source: ConnectedRepositoryRow;
  observed: string | null;
  running: boolean;
  token: string;
};

async function prepare(
  transaction: PgTransactionClient,
  dependencies: ConnectedRepositoryDependencies,
  scope: RepositoryScope,
  signal: AbortSignal,
): Promise<Prepared | null> {
  const source = await findConnectedRepository(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const readToken = dependencies.readToken;
  if (
    source === undefined || source.connectionStatus !== "enabled" ||
    source.installationStatus !== "enabled" || readToken === null ||
    dependencies.listBranches === undefined
  ) return null;
  const observed = await latestDefaultBranchBase(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const running = await checkInFlight(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const token = observed === null || running
    ? ""
    : await readToken(transaction, source, signal);
  return { source, observed, running, token };
}

export function createBaseRefresh(dependencies: BaseRefreshDependencies) {
  const connected = dependencies.connected;
  const timeoutMs = dependencies.headTimeoutMs ?? BRANCH_HEAD_TIMEOUT_MS;
  return async (scope: RepositoryScope): Promise<BaseRefreshOutcome> => {
    const signal = new AbortController().signal;
    const prepared = await dependencies.transact((transaction) =>
      prepare(transaction, connected, scope, signal)
    );
    const listBranches = connected.listBranches;
    if (prepared === null || listBranches === undefined) {
      return "not_connected";
    }
    return await refreshStaleBase({
      observedBase: () => Promise.resolve(prepared.observed),
      checkRunning: () => Promise.resolve(prepared.running),
      readHead: async () => {
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(), timeoutMs);
        try {
          const branches = await listBranches(
            {
              token: prepared.token,
              owner: prepared.source.owner,
              name: prepared.source.name,
            },
            { query: prepared.source.defaultBranch, limit: 100 },
            deadline.signal,
          );
          return branches.find((branch) =>
            branch.name === prepared.source.defaultBranch
          )?.headSha ?? null;
        } catch (error) {
          if (deadline.signal.aborted) return null;
          throw error;
        } finally {
          clearTimeout(timer);
        }
      },
      startCheck: () =>
        dependencies.transact(async (transaction) => {
          if (
            await checkInFlight(
              transaction,
              scope.organizationId,
              scope.repositoryId,
            )
          ) return;
          await startDefaultBranchCheck(
            systemContext(transaction, scope, signal),
            connected,
            scope.repositoryId,
          );
        }),
    });
  };
}

export type BaseRefresh = ReturnType<typeof createBaseRefresh>;

export type BaseRefreshWatcher = Readonly<{
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}>;

export const BASE_REFRESH_LOCK = "bakery.repository_base_refresh";

type SweepCursor = { updatedAt: Date; id: string };

type ChangedTask = {
  id: string;
  updated_at: Date;
  organization_id: string;
  repository_id: string;
};

export function createBaseRefreshWatcher(options: {
  transact: Transact;
  refresh: (scope: RepositoryScope) => Promise<BaseRefreshOutcome>;
  intervalMs?: number;
  batch?: number;
}): BaseRefreshWatcher {
  const intervalMs = options.intervalMs ?? BASE_REFRESH_INTERVAL_MS;
  const batch = options.batch ?? BASE_REFRESH_BATCH;
  let cursor: SweepCursor | null = null;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const refreshOne = async (row: ChangedTask): Promise<void> => {
    try {
      const outcome = await options.refresh({
        organizationId: row.organization_id,
        repositoryId: row.repository_id,
      });
      console.info(JSON.stringify({
        component: "projects",
        event: "repository_base_refresh",
        outcome,
        repositoryId: row.repository_id,
      }));
    } catch (error) {
      console.warn(JSON.stringify({
        component: "projects",
        event: "repository_base_refresh_failed",
        repositoryId: row.repository_id,
        errorClass: error instanceof Error ? error.name : typeof error,
      }));
    }
  };

  const sweep = (): Promise<void> =>
    options.transact(async (transaction) => {
      const lock = await transaction.query<{ locked: boolean }>(
        "select pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) as locked",
        [BASE_REFRESH_LOCK],
      );
      if (lock.rows[0]?.locked !== true) return;
      const done = new Set<string>();
      for (;;) {
        const page = await transaction.query<ChangedTask>(
          `select t.id, t.updated_at, t.organization_id, t.repository_id
             from bakery.tasks t
            where t.repository_id is not null
              and (t.updated_at, t.id) > (
                coalesce($1::timestamptz,
                  clock_timestamp() - $3::double precision * interval '1 millisecond'),
                coalesce($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid))
            order by t.updated_at, t.id
            limit $4`,
          [cursor?.updatedAt ?? null, cursor?.id ?? null, intervalMs, batch],
        );
        for (const row of page.rows) {
          const key = `${row.organization_id}/${row.repository_id}`;
          if (!done.has(key)) {
            done.add(key);
            await refreshOne(row);
          }
          cursor = { updatedAt: row.updated_at, id: row.id };
        }
        if (page.rows.length < batch) return;
      }
    });

  const tick = (): Promise<void> => {
    running ??= sweep().catch(() => {}).finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    tick,
    start() {
      timer ??= setInterval(() => void tick(), intervalMs);
    },
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}

export function transactOn(database: PgDatabase): Transact {
  return (work) => withPgTransaction(database, work);
}
