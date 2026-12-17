import process from "node:process";
export type RunJob = Readonly<{
  name: string;
  status: string;
  conclusion: string | null;
}>;

export type PriorRun = Readonly<{
  id: number;
  createdAt: string;
  conclusion: string | null;
  jobs: readonly RunJob[];
}>;

export type PriorGateVerdict = Readonly<{
  ok: boolean;
  pending: boolean;
  reason: string;
}>;

const PENDING_CHECKS = 180;
const PENDING_PAUSE_MS = 30_000;

export const AGGREGATE_JOB = "required / full-stack aggregate";

const ROUTE_JOB = "route / changed files";

const METADATA_ROUTE_JOBS = new Set([
  ROUTE_JOB,
  "fast / semantic metadata",
  "fast / git diff check",
  AGGREGATE_JOB,
]);

export function isUnroutedRun(run: PriorRun): boolean {
  const route = run.jobs.find((job) => job.name === ROUTE_JOB);
  return run.jobs.length === 0 ||
    (route !== undefined && route.status !== "completed");
}

export function isMetadataRun(run: PriorRun): boolean {
  return !isUnroutedRun(run) &&
    run.jobs.every((job) =>
      METADATA_ROUTE_JOBS.has(job.name) || job.conclusion === "skipped"
    );
}

export function priorGateVerdict(
  runs: readonly PriorRun[],
  currentRunId: number,
): PriorGateVerdict {
  const prior = runs
    .filter((run) =>
      run.id !== currentRunId && run.conclusion !== "cancelled" &&
      !isMetadataRun(run)
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latest = prior[0];
  if (latest !== undefined && isUnroutedRun(latest)) {
    return {
      ok: false,
      pending: true,
      reason: `run ${latest.id} for this head has not been routed yet`,
    };
  }
  if (latest === undefined) {
    return {
      ok: false,
      pending: false,
      reason: "no checked run exists for this head",
    };
  }
  const aggregate = latest.jobs.find((job) => job.name === AGGREGATE_JOB);
  if (aggregate === undefined || aggregate.status !== "completed") {
    return {
      ok: false,
      pending: true,
      reason: `run ${latest.id} for this head has not finished`,
    };
  }
  if (aggregate.conclusion !== "success") {
    return {
      ok: false,
      pending: false,
      reason: `run ${latest.id} for this head ended ${aggregate.conclusion}`,
    };
  }
  return {
    ok: true,
    pending: false,
    reason: `run ${latest.id} for this head passed`,
  };
}

export async function awaitPriorGateVerdict(
  readRuns: () => Promise<readonly PriorRun[]>,
  currentRunId: number,
  wait: Readonly<{
    attempts: number;
    pause: () => Promise<void>;
    onPending?: (verdict: PriorGateVerdict) => void;
  }>,
): Promise<PriorGateVerdict> {
  for (let attempt = 1;; attempt += 1) {
    const verdict = priorGateVerdict(await readRuns(), currentRunId);
    if (!verdict.pending || attempt >= wait.attempts) return verdict;
    wait.onPending?.(verdict);
    await wait.pause();
  }
}

async function githubJson(url: string, token: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${url}`);
  }
  return await response.json();
}

async function run(): Promise<void> {
  const api = process.env["GITHUB_API_URL"] ?? "https://api.github.com";
  const repository = process.env["GITHUB_REPOSITORY"];
  const token = process.env["GITHUB_TOKEN"];
  const head = process.env["HEAD_SHA"];
  const currentRunId = Number(process.env["GITHUB_RUN_ID"]);
  const workflowId = process.env["WORKFLOW_FILE"] ?? "ci.yml";
  if (!repository || !token || !head || !Number.isSafeInteger(currentRunId)) {
    console.error(
      "prior gate verdict: missing repository, token, head or run id",
    );
    process.exit(1);
  }
  const readRuns = async (): Promise<PriorRun[]> => {
    const listed = await githubJson(
      `${api}/repos/${repository}/actions/workflows/${workflowId}/runs?head_sha=${head}&event=pull_request&per_page=50`,
      token,
    ) as {
      workflow_runs: {
        id: number;
        created_at: string;
        conclusion: string | null;
      }[];
    };
    const runs: PriorRun[] = [];
    for (const listedRun of listed.workflow_runs) {
      const jobs = await githubJson(
        `${api}/repos/${repository}/actions/runs/${listedRun.id}/jobs?per_page=100`,
        token,
      ) as {
        jobs: { name: string; status: string; conclusion: string | null }[];
      };
      runs.push({
        id: listedRun.id,
        createdAt: listedRun.created_at,
        conclusion: listedRun.conclusion,
        jobs: jobs.jobs.map(({ name, status, conclusion }) => ({
          name,
          status,
          conclusion,
        })),
      });
    }
    return runs;
  };
  const verdict = await awaitPriorGateVerdict(readRuns, currentRunId, {
    attempts: PENDING_CHECKS,
    pause: () =>
      new Promise((resolve) => setTimeout(resolve, PENDING_PAUSE_MS)),
    onPending: (pending) =>
      console.log(`prior gate verdict: waiting, ${pending.reason}`),
  });
  console.log(`prior gate verdict: ${verdict.reason}`);
  if (!verdict.ok) process.exit(1);
}

if (import.meta.main) await run();
