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

export type PriorGateVerdict = Readonly<{ ok: boolean; reason: string }>;

export const AGGREGATE_JOB = "required / full-stack aggregate";

const METADATA_ROUTE_JOBS = new Set([
  "route / changed files",
  "fast / semantic metadata",
  "fast / git diff check",
  AGGREGATE_JOB,
]);

export function isMetadataRun(run: PriorRun): boolean {
  return run.jobs.every((job) =>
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
  if (latest === undefined) {
    return { ok: false, reason: "no checked run exists for this head" };
  }
  const aggregate = latest.jobs.find((job) => job.name === AGGREGATE_JOB);
  if (aggregate === undefined || aggregate.status !== "completed") {
    return {
      ok: false,
      reason: `run ${latest.id} for this head has not finished`,
    };
  }
  if (aggregate.conclusion !== "success") {
    return {
      ok: false,
      reason: `run ${latest.id} for this head ended ${aggregate.conclusion}`,
    };
  }
  return { ok: true, reason: `run ${latest.id} for this head passed` };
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
  const api = Deno.env.get("GITHUB_API_URL") ?? "https://api.github.com";
  const repository = Deno.env.get("GITHUB_REPOSITORY");
  const token = Deno.env.get("GITHUB_TOKEN");
  const head = Deno.env.get("HEAD_SHA");
  const currentRunId = Number(Deno.env.get("GITHUB_RUN_ID"));
  const workflowId = Deno.env.get("WORKFLOW_FILE") ?? "ci.yml";
  if (!repository || !token || !head || !Number.isSafeInteger(currentRunId)) {
    console.error(
      "prior gate verdict: missing repository, token, head or run id",
    );
    Deno.exit(1);
  }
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
  const verdict = priorGateVerdict(runs, currentRunId);
  console.log(`prior gate verdict: ${verdict.reason}`);
  if (!verdict.ok) Deno.exit(1);
}

if (import.meta.main) await run();
