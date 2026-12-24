import {
  DEFAULT_REQUEST_DEADLINE_MS,
  StandardError,
} from "@bakery/contracts/http";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "@bakery/persistence";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedRepositoryRow,
  type ConnectedTokenMint,
  findConnectedRepository,
} from "./connected-source.ts";
import type { RepositoryCheckRefusal } from "@bakery/contracts/source-reasons";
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
  | "head_not_ready"
  | "check_started"
  | "check_refused";

export type BaseRefreshSteps = {
  observedBase(): Promise<string | null>;
  checkedBase?(): Promise<string | null>;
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
  const checked = steps.checkedBase === undefined
    ? null
    : await steps.checkedBase();
  if (head === checked) return "head_not_ready";
  try {
    await steps.startCheck();
  } catch (error) {
    if (refusal(error)) return "check_refused";
    throw error;
  }
  return "check_started";
}

async function activeDefaultBranchBase(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<string | null> {
  const result = await transaction.query<{ base_sha: string }>(
    `select o.base_sha
       from bakery.repositories r
       join bakery.repository_profiles p
         on p.organization_id = r.organization_id and p.id = r.active_profile_id
       join bakery.repository_profile_observations o
         on o.organization_id = p.organization_id and o.repository_id = r.id
        and o.profile_id = p.id and o.profile_revision = p.revision
        and o.profile_digest = p.digest
      where r.organization_id = $1 and r.id = $2 and r.archived_at is null
        and p.config->'branches'->>'base' = r.default_branch
      order by o.observed_at desc, o.id desc
      limit 1`,
    [organizationId, repositoryId],
  );
  return result.rows[0]?.base_sha ?? null;
}

async function latestCheckedDefaultBranchBase(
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
  startCheck?: typeof startDefaultBranchCheck;
};

export type RepositoryScope = {
  organizationId: string;
  repositoryId: string;
};

type Prepared = {
  source: ConnectedRepositoryRow;
  observed: string | null;
  checked: string | null;
  running: boolean;
  mint: ConnectedTokenMint;
};

const noTokenNeeded: ConnectedTokenMint = () => Promise.resolve("");

async function prepare(
  transaction: PgTransactionClient,
  dependencies: ConnectedRepositoryDependencies,
  scope: RepositoryScope,
): Promise<Prepared | null> {
  const source = await findConnectedRepository(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const prepareToken = dependencies.prepareToken;
  if (
    source === undefined || source.connectionStatus !== "enabled" ||
    source.installationStatus !== "enabled" || prepareToken === null ||
    dependencies.listBranches === undefined
  ) return null;
  const observed = await activeDefaultBranchBase(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const checked = await latestCheckedDefaultBranchBase(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const running = await checkInFlight(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  const mint = observed === null || running
    ? noTokenNeeded
    : await prepareToken(transaction, source);
  return { source, observed, checked, running, mint };
}

const MACHINE_REFUSALS: ReadonlyMap<unknown, RepositoryCheckRefusal> = new Map<
  unknown,
  RepositoryCheckRefusal
>([
  ["no_machine_linked", "repository_check_no_machine"],
  ["no_machine_ready", "repository_check_machine_offline"],
]);

const SOURCE_REFUSALS: ReadonlySet<string> = new Set([
  "source_unreadable",
  "source_too_large",
  "source_limit",
  "branch_not_found",
]);

const SOURCE_FAULTS: ReadonlySet<string> = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
]);

export function repositoryCheckRefusal(
  error: StandardError,
): RepositoryCheckRefusal {
  const reason = error.params?.reason;
  const machine = MACHINE_REFUSALS.get(reason);
  if (machine !== undefined) return machine;
  if (
    (typeof reason === "string" && SOURCE_REFUSALS.has(reason)) ||
    SOURCE_FAULTS.has(error.code)
  ) {
    return "repository_check_source_unreadable";
  }
  return "repository_check_refused";
}

export type BaseRefreshResult = Readonly<{
  outcome: BaseRefreshOutcome;
  refusal: RepositoryCheckRefusal | null;
}>;

export function createBaseRefresh(dependencies: BaseRefreshDependencies) {
  const refresh = createExplainedBaseRefresh(dependencies);
  return async (scope: RepositoryScope): Promise<BaseRefreshOutcome> =>
    (await refresh(scope)).outcome;
}

export function createExplainedBaseRefresh(
  dependencies: BaseRefreshDependencies,
) {
  const connected = dependencies.connected;
  const timeoutMs = dependencies.headTimeoutMs ?? BRANCH_HEAD_TIMEOUT_MS;
  return async (scope: RepositoryScope): Promise<BaseRefreshResult> => {
    const signal = new AbortController().signal;
    const prepared = await dependencies.transact((transaction) =>
      prepare(transaction, connected, scope)
    );
    const listBranches = connected.listBranches;
    if (prepared === null || listBranches === undefined) {
      return { outcome: "not_connected", refusal: null };
    }
    const refused: { refusal: RepositoryCheckRefusal | null } = {
      refusal: null,
    };
    const outcome = await refreshStaleBase({
      observedBase: () => Promise.resolve(prepared.observed),
      checkedBase: () => Promise.resolve(prepared.checked),
      checkRunning: () => Promise.resolve(prepared.running),
      readHead: async () => {
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(), timeoutMs);
        try {
          const branches = await listBranches(
            {
              token: await prepared.mint(deadline.signal),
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
      startCheck: async () => {
        const start = dependencies.startCheck ?? startDefaultBranchCheck;
        try {
          await start(dependencies.transact, connected, {
            ...scope,
            signal,
          });
        } catch (error) {
          if (error instanceof StandardError) {
            refused.refusal = repositoryCheckRefusal(error);
          }
          throw error;
        }
      },
    });
    return {
      outcome,
      refusal: outcome === "check_refused" ? refused.refusal : null,
    };
  };
}

export type BaseRefresh = ReturnType<typeof createBaseRefresh>;

export const RUN_START_BASE_WAIT_MS = 12_000;
export const RUN_START_BASE_RETRY_SECONDS = 15;
export const RUN_START_BASE_POLL_MS = 500;

export type BaseCheckWait = "settled" | "timed_out";

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function waitForBaseCheck(
  transact: Transact,
  scope: RepositoryScope,
  options: { signal: AbortSignal; waitMs?: number; pollMs?: number },
): Promise<BaseCheckWait> {
  const deadline = Date.now() + (options.waitMs ?? RUN_START_BASE_WAIT_MS);
  const pollMs = options.pollMs ?? RUN_START_BASE_POLL_MS;
  for (;;) {
    options.signal.throwIfAborted();
    const running = await transact((transaction) =>
      checkInFlight(transaction, scope.organizationId, scope.repositoryId)
    );
    if (!running) return "settled";
    const left = deadline - Date.now();
    if (left <= 0) return "timed_out";
    await pause(Math.min(pollMs, left), options.signal);
  }
}

export const RUN_START_BASE_EXPECTED_CHECK_SECONDS = 120;
export const RUN_START_BASE_MAX_RETRY_SECONDS = 300;

export function checkRetryAfterSeconds(elapsedSeconds: number): number {
  const remaining = Math.ceil(
    RUN_START_BASE_EXPECTED_CHECK_SECONDS - Math.max(0, elapsedSeconds),
  );
  return Math.min(
    RUN_START_BASE_MAX_RETRY_SECONDS,
    Math.max(RUN_START_BASE_RETRY_SECONDS, remaining),
  );
}

async function runningCheckElapsedSeconds(
  transaction: PgTransactionClient,
  scope: RepositoryScope,
): Promise<number | null> {
  const result = await transaction.query<{ elapsed: string }>(
    `select extract(epoch from (clock_timestamp() - o.created_at))::text as elapsed
       from bakery.repository_onboardings o
       join bakery.jobs j on j.organization_id = o.organization_id and j.id = o.job_id
      where o.organization_id = $1 and o.repository_id = $2
        and j.status not in ('completed', 'failed', 'canceled')
      order by o.created_at desc limit 1`,
    [scope.organizationId, scope.repositoryId],
  );
  const elapsed = result.rows[0]?.elapsed;
  return elapsed === undefined ? null : Number(elapsed);
}

export async function runningCheckRetryAfterSeconds(
  transact: Transact,
  scope: RepositoryScope,
): Promise<number> {
  const elapsed = await transact((transaction) =>
    runningCheckElapsedSeconds(transaction, scope)
  );
  return elapsed === null
    ? RUN_START_BASE_RETRY_SECONDS
    : checkRetryAfterSeconds(elapsed);
}

export type RunStartBaseResult = {
  outcome: BaseRefreshOutcome;
  check: BaseCheckWait | null;
  refusal?: RepositoryCheckRefusal;
  retryAfterSeconds?: number;
};

export type RunStartBase = (
  scope: RepositoryScope,
  signal: AbortSignal,
) => Promise<RunStartBaseResult>;

const AWAITED_CHECK: ReadonlySet<BaseRefreshOutcome> = new Set([
  "check_started",
  "check_running",
]);

export const RUN_START_REQUEST_BUDGET_MS = DEFAULT_REQUEST_DEADLINE_MS;
export const RUN_START_RESERVE_MS = 1_500;

export function runStartWaitMs(options: {
  capMs?: number;
  budgetMs?: number;
  reserveMs?: number;
  elapsedMs: number;
}): number {
  const cap = options.capMs ?? RUN_START_BASE_WAIT_MS;
  const budget = options.budgetMs ?? RUN_START_REQUEST_BUDGET_MS;
  const reserve = options.reserveMs ?? RUN_START_RESERVE_MS;
  return Math.max(0, Math.min(cap, budget - reserve - options.elapsedMs));
}

function endedByRequestDeadline(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === "deadline";
}

async function raceBudget<T>(
  work: Promise<T>,
  budgetMs: number,
  signal: AbortSignal,
): Promise<T | "timed_out"> {
  if (endedByRequestDeadline(signal)) {
    work.catch(() => undefined);
    return "timed_out";
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const expiry = new Promise<"timed_out">((resolve, reject) => {
    timer = setTimeout(() => resolve("timed_out"), budgetMs);
    onAbort = () => {
      if (endedByRequestDeadline(signal)) resolve("timed_out");
      else reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export function createRunStartBase(
  dependencies: BaseRefreshDependencies & {
    waitMs?: number;
    pollMs?: number;
    budgetMs?: number;
    reserveMs?: number;
  },
): RunStartBase {
  const refresh = createExplainedBaseRefresh(dependencies);
  const settleOnce = async (
    scope: RepositoryScope,
    signal: AbortSignal,
    startedAt: number,
  ): Promise<RunStartBaseResult> => {
    const refreshMs = runStartWaitMs({
      capMs: Number.POSITIVE_INFINITY,
      budgetMs: dependencies.budgetMs,
      reserveMs: dependencies.reserveMs,
      elapsedMs: Date.now() - startedAt,
    });
    const refreshed = await raceBudget(refresh(scope), refreshMs, signal);
    if (refreshed === "timed_out") {
      return { outcome: "check_running", check: "timed_out" };
    }
    const { outcome, refusal } = refreshed;
    const awaited = AWAITED_CHECK.has(outcome) ||
      (outcome === "check_refused" && await dependencies.transact(
        (transaction) =>
          checkInFlight(
            transaction,
            scope.organizationId,
            scope.repositoryId,
          ),
      ));
    if (!awaited) {
      return refusal === null
        ? { outcome, check: null }
        : { outcome, check: null, refusal };
    }
    const waitMs = runStartWaitMs({
      capMs: dependencies.waitMs,
      budgetMs: dependencies.budgetMs,
      reserveMs: dependencies.reserveMs,
      elapsedMs: Date.now() - startedAt,
    });
    try {
      const check = await waitForBaseCheck(dependencies.transact, scope, {
        signal,
        waitMs,
        pollMs: dependencies.pollMs,
      });
      return { outcome, check };
    } catch (error) {
      if (endedByRequestDeadline(signal)) {
        return { outcome, check: "timed_out" };
      }
      throw error;
    }
  };
  return async (scope, signal) => {
    const startedAt = Date.now();
    const first = await settleOnce(scope, signal, startedAt);
    const settled = settledSomeoneElsesCheck(first)
      ? await settleOnce(scope, signal, startedAt)
      : first;
    if (settled.check !== "timed_out") return settled;
    return {
      ...settled,
      retryAfterSeconds: await runningCheckRetryAfterSeconds(
        dependencies.transact,
        scope,
      ),
    };
  };
}

function settledSomeoneElsesCheck(result: RunStartBaseResult): boolean {
  return result.outcome === "check_running" && result.check === "settled";
}

export type BaseRefreshWatcher = Readonly<{
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}>;

export const BASE_REFRESH_LEASE_MS = 600_000;
export const BASE_REFRESH_MAX_PAGES = 20;
const RETRY_BACKOFF_LIMIT = 5;

type SweepCursor = { updatedAt: Date; id: string };

type ChangedTask = {
  id: string;
  updated_at: Date;
  organization_id: string;
  repository_id: string;
};

type DueRepository = { organization_id: string; repository_id: string };

const UNFINISHED: ReadonlySet<BaseRefreshOutcome> = new Set([
  "head_unknown",
  "check_refused",
]);

export function retryDelayMs(intervalMs: number, attempts: number): number {
  return intervalMs *
    2 ** Math.min(Math.max(attempts - 1, 0), RETRY_BACKOFF_LIMIT);
}

async function takeLease(
  transaction: PgTransactionClient,
  scope: RepositoryScope,
  owner: string,
  leaseMs: number,
): Promise<number | null> {
  const result = await transaction.query<{ attempts: number }>(
    `insert into bakery.repository_base_refreshes as r (
       organization_id, repository_id, lease_owner, leased_until,
       next_attempt_at, attempts)
     values ($1, $2, $3,
       clock_timestamp() + $4::double precision * interval '1 millisecond',
       clock_timestamp() + $4::double precision * interval '1 millisecond', 1)
     on conflict (organization_id, repository_id) do update
       set lease_owner = excluded.lease_owner,
           leased_until = excluded.leased_until,
           next_attempt_at = excluded.leased_until,
           attempts = r.attempts + 1,
           updated_at = clock_timestamp()
     where r.leased_until is null or r.leased_until < clock_timestamp()
     returning r.attempts`,
    [scope.organizationId, scope.repositoryId, owner, leaseMs],
  );
  return result.rows[0]?.attempts ?? null;
}

async function releaseLease(
  transaction: PgTransactionClient,
  scope: RepositoryScope,
  owner: string,
  failure: { code: string; retryInMs: number } | null,
): Promise<void> {
  await transaction.query(
    `update bakery.repository_base_refreshes
        set lease_owner = null,
            leased_until = null,
            attempts = case when $4::text is null then 0 else attempts end,
            next_attempt_at = case when $4::text is null then null
              else clock_timestamp() + $5::double precision * interval '1 millisecond' end,
            last_error_code = $4::text,
            updated_at = clock_timestamp()
      where organization_id = $1 and repository_id = $2 and lease_owner = $3`,
    [
      scope.organizationId,
      scope.repositoryId,
      owner,
      failure?.code ?? null,
      failure?.retryInMs ?? 0,
    ],
  );
}

export function createBaseRefreshWatcher(options: {
  transact: Transact;
  refresh: (scope: RepositoryScope) => Promise<BaseRefreshOutcome>;
  intervalMs?: number;
  batch?: number;
  maxPages?: number;
  leaseMs?: number;
  owner?: string;
}): BaseRefreshWatcher {
  const intervalMs = options.intervalMs ?? BASE_REFRESH_INTERVAL_MS;
  const batch = options.batch ?? BASE_REFRESH_BATCH;
  const maxPages = options.maxPages ?? BASE_REFRESH_MAX_PAGES;
  const leaseMs = options.leaseMs ?? BASE_REFRESH_LEASE_MS;
  const owner = options.owner ?? crypto.randomUUID();
  let cursor: SweepCursor | null = null;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const keyOf = (scope: RepositoryScope) =>
    `${scope.organizationId}/${scope.repositoryId}`;

  const refreshOne = async (scope: RepositoryScope): Promise<void> => {
    const attempts = await options.transact((transaction) =>
      takeLease(transaction, scope, owner, leaseMs)
    );
    if (attempts === null) return;
    let failure: { code: string; retryInMs: number } | null = null;
    const retryInMs = retryDelayMs(intervalMs, attempts);
    try {
      const outcome = await options.refresh(scope);
      if (UNFINISHED.has(outcome)) failure = { code: outcome, retryInMs };
      console.info(JSON.stringify({
        component: "projects",
        event: "repository_base_refresh",
        outcome,
        repositoryId: scope.repositoryId,
      }));
    } catch (error) {
      failure = { code: "refresh_failed", retryInMs };
      console.warn(JSON.stringify({
        component: "projects",
        event: "repository_base_refresh_failed",
        repositoryId: scope.repositoryId,
        errorClass: error instanceof Error ? error.name : typeof error,
      }));
    }
    await options.transact((transaction) =>
      releaseLease(transaction, scope, owner, failure)
    );
  };

  const changedRepositories = async (): Promise<RepositoryScope[]> => {
    const claimed = new Map<string, RepositoryScope>();
    const highWater = await options.transact(async (transaction) =>
      (await transaction.query<{ high_water: Date }>(
        "select clock_timestamp() as high_water",
      )).rows[0]?.high_water ?? null
    );
    if (highWater === null) return [];
    for (let page = 0; page < maxPages; page += 1) {
      const rows = await options.transact(async (transaction) =>
        (await transaction.query<ChangedTask>(
          `select t.id, t.updated_at, t.organization_id, t.repository_id
             from bakery.tasks t
            where t.repository_id is not null
              and t.updated_at <= $5::timestamptz
              and (t.updated_at, t.id) > (
                coalesce($1::timestamptz,
                  $5::timestamptz - $3::double precision * interval '1 millisecond'),
                coalesce($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid))
            order by t.updated_at, t.id
            limit $4`,
          [
            cursor?.updatedAt ?? null,
            cursor?.id ?? null,
            intervalMs,
            batch,
            highWater,
          ],
        )).rows
      );
      for (const row of rows) {
        const scope = {
          organizationId: row.organization_id,
          repositoryId: row.repository_id,
        };
        claimed.set(keyOf(scope), scope);
        cursor = { updatedAt: row.updated_at, id: row.id };
      }
      if (rows.length < batch) break;
    }
    return [...claimed.values()];
  };

  const dueRetries = (): Promise<RepositoryScope[]> =>
    options.transact(async (transaction) =>
      (await transaction.query<DueRepository>(
        `select organization_id, repository_id
           from bakery.repository_base_refreshes
          where next_attempt_at <= clock_timestamp()
            and (leased_until is null or leased_until < clock_timestamp())
          order by next_attempt_at, organization_id, repository_id
          limit $1`,
        [batch],
      )).rows.map((row) => ({
        organizationId: row.organization_id,
        repositoryId: row.repository_id,
      }))
    );

  const sweep = async (): Promise<void> => {
    const due = new Map<string, RepositoryScope>();
    for (const scope of await changedRepositories()) {
      due.set(keyOf(scope), scope);
    }
    for (const scope of await dueRetries()) due.set(keyOf(scope), scope);
    for (const scope of due.values()) await refreshOne(scope);
  };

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
