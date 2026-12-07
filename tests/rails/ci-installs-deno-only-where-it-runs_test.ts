import { assertEquals } from "@std/assert";
import { parse } from "yaml";

type Workflow = { jobs: Record<string, { steps?: { uses?: string }[] }> };

Deno.test("only the CI jobs that still start Deno install it", async () => {
  const workflow = parse(
    await Deno.readTextFile(".github/workflows/ci.yml"),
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
