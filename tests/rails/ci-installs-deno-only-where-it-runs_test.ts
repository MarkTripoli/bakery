import { assertEquals } from "../helpers/assert.ts";
import { parse } from "yaml";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

type Workflow = { jobs: Record<string, { steps?: { uses?: string }[] }> };

test("only the CI jobs that still start Deno install it", async () => {
  const workflow = parse(
    await readFile(".github/workflows/ci.yml", "utf8"),
  ) as Workflow;
  const installing = Object.entries(workflow.jobs)
    .filter(([, job]) =>
      job.steps?.some((step) => step.uses?.startsWith("denoland/setup-deno@"))
    )
    .map(([name]) => name);
  assertEquals(installing.sort(), [
    "contract",
    "contract_shard_b",
    "contract_shard_c",
    "e2e",
    "integration",
    "load",
    "native_worker",
    "rails",
    "recovery",
    "security",
    "typecheck",
    "ui_quality",
    "unit",
    "unit_shard_b",
  ]);
});
