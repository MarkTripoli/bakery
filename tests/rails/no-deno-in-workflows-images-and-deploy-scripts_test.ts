import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { assertEquals } from "../helpers/assert.ts";

type Step = { uses?: string; run?: string };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const FORWARDS_THE_OPERATORS_DENO_CACHE_TO_CODING_AGENTS = [
  "apps/worker/scripts/run-worker.sh",
];

const DENO_WORD = /\bdeno\b/i;
const DENO_ANYWHERE = /deno/i;

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\0").filter((path) => path.length > 0);
}

const ASSERTS_DENO_ABSENT = /! command -v deno/g;

function mentioning(paths: string[], pattern: RegExp): string[] {
  return paths
    .filter((path) =>
      pattern.test(readFileSync(path, "utf8").replace(ASSERTS_DENO_ABSENT, ""))
    )
    .sort();
}

function stepsOf(path: string): Step[] {
  const workflow = parse(readFileSync(path, "utf8")) as Workflow;
  return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
}

const WORKFLOWS = trackedFiles().filter((path) =>
  /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
);

test("no workflow step runs deno", () => {
  const runningDeno = WORKFLOWS.filter((path) =>
    stepsOf(path).some((step) => DENO_WORD.test(step.run ?? ""))
  );
  assertEquals(runningDeno, []);
});

test("no workflow installs deno", () => {
  const installingDeno = WORKFLOWS.filter((path) =>
    stepsOf(path).some((step) => step.uses?.startsWith("denoland/") === true)
  );
  assertEquals(installingDeno, []);
});

test("no Dockerfile installs or calls deno", () => {
  const dockerfiles = trackedFiles().filter((path) =>
    /(^|\/)([^/]*\.)?Dockerfile$/.test(path)
  );
  assertEquals(
    mentioning(dockerfiles, DENO_ANYWHERE),
    [],
  );
});

test("no deploy or launch script installs or calls deno", () => {
  const scripts = trackedFiles().filter((path) =>
    /^(scripts\/deploy|infra|apps\/[^/]+\/scripts|\.devcontainer)\/.*\.(sh|mjs)$/
      .test(path) || /^\.devcontainer\/[^/]+$/.test(path)
  );
  assertEquals(
    mentioning(scripts, DENO_ANYWHERE),
    FORWARDS_THE_OPERATORS_DENO_CACHE_TO_CODING_AGENTS,
  );
});
