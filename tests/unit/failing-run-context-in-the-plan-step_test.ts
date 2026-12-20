import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";
import { withFailingRunContext } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { PLAN_STEP_KEY } from "../../apps/server/src/modules/execution/step-notes.ts";

// #2204. The plan step's prompt carries the failing-run text; other steps are
// untouched; an absent or empty text (no link, a link to another repository)
// changes nothing; a refusal arrives as plain text and is carried as given.

function fake() {
  const queries: { sql: string; params: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  };
  return { queries, transaction: transaction as never };
}

function run(stepKey: string, context: string | undefined) {
  const { queries, transaction } = fake();
  const result = withFailingRunContext(transaction, {
    organizationId: "org",
    runId: "run",
    runStepId: "step",
    stepKey,
    value: { prompt: "Plan it." },
    context,
  });
  return { queries, result };
}

test("the plan step's prompt gets the context and the dispatch records it", async () => {
  const { queries, result } = run(PLAN_STEP_KEY, "Failing job: unit");
  assertEquals((await result).prompt, "Plan it.\n\nFailing job: unit");
  assertEquals(queries.length, 1);
  assertEquals(queries[0]!.params, ["org", "run", "step", "Failing job: unit"]);
});

test("other steps are untouched", async () => {
  const { queries, result } = run("implement", "Failing job: unit");
  assertEquals(await result, { prompt: "Plan it." });
  assertEquals(queries.length, 0);
});

test("no context, or a link to a different repository, leaves the prompt alone", async () => {
  for (const context of [undefined, ""]) {
    const { queries, result } = run(PLAN_STEP_KEY, context);
    assertEquals(await result, { prompt: "Plan it." });
    assertEquals(queries.length, 0);
  }
});

test("a refused token mint gives the plain statement in the prompt", async () => {
  const statement = "GitHub Actions run a/b#1: the logs were not read. " +
    "Continuing without them.";
  const { result } = run(PLAN_STEP_KEY, statement);
  assertEquals((await result).prompt, `Plan it.\n\n${statement}`);
});

test("the fetch runs before the step transaction opens", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const fetched = text.indexOf("await options.failingRunContext(");
  const opened = text.indexOf("withPgTransaction", fetched);
  assertEquals(fetched > 0 && opened > fetched, true);
});
