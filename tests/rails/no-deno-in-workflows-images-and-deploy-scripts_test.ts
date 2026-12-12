import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { assertEquals } from "../helpers/assert.ts";

type Step = { uses?: string; run?: string };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const STILL_INSTALLING_DENO = {
  dockerfiles: ["apps/worker/Dockerfile"],
  deployScripts: [
    "apps/worker/scripts/run-worker.sh",
    "scripts/deploy/bootstrap-host.sh",
  ],
};

const CI_WORKFLOW = ".github/workflows/ci.yml";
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

test("no workflow but ci.yml installs deno", () => {
  const installingDeno = WORKFLOWS.filter((path) =>
    stepsOf(path).some((step) => step.uses?.startsWith("denoland/") === true)
  );
  assertEquals(installingDeno.filter((path) => path !== CI_WORKFLOW), []);
});

test("only the listed Dockerfiles install or call deno", () => {
  const dockerfiles = trackedFiles().filter((path) =>
    /(^|\/)([^/]*\.)?Dockerfile$/.test(path)
  );
  assertEquals(
    mentioning(dockerfiles, DENO_ANYWHERE),
    STILL_INSTALLING_DENO.dockerfiles,
  );
});

test("only the listed deploy and launch scripts install or call deno", () => {
  const scripts = trackedFiles().filter((path) =>
    /^(scripts\/deploy|infra|apps\/[^/]+\/scripts|\.devcontainer)\/.*\.(sh|mjs)$/
      .test(path) || /^\.devcontainer\/[^/]+$/.test(path)
  );
  assertEquals(
    mentioning(scripts, DENO_ANYWHERE),
    STILL_INSTALLING_DENO.deployScripts,
  );
});
