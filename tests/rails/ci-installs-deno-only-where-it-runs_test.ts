import { assertEquals } from "../helpers/assert.ts";
import { parse } from "yaml";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

type Workflow = { jobs: Record<string, { steps?: { uses?: string }[] }> };

const JOBS_THAT_STILL_START_DENO = {
  rails:
    "codex-test-credentials and harness-git-survives-a-path-change spawn a deno run child, and lane-home-isolation asks deno info when DENO_DIR is unset",
  typecheck: "typecheck:tests runs deno check over every tests lane",
  recovery:
    "three recovery tests spawn deno run children: fixed-coding-preset, external-effect-executor and materialize-authorized-skills-worker-cache",
  e2e:
    "no test spawns a real deno binary, but the compose stacks cannot run on the host this was checked on, so it stays installed until a CI run proves it unneeded",
};

test("only the CI jobs that still start Deno install it", async () => {
  const workflow = parse(
    await readFile(".github/workflows/ci.yml", "utf8"),
  ) as Workflow;
  const installing = Object.entries(workflow.jobs)
    .filter(([, job]) =>
      job.steps?.some((step) => step.uses?.startsWith("denoland/setup-deno@"))
    )
    .map(([name]) => name);
  assertEquals(
    installing.sort(),
    Object.keys(JOBS_THAT_STILL_START_DENO).sort(),
  );
});
