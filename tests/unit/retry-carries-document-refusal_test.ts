import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  carryDocumentRefusalIntoRetry,
  documentRefusalPrompt,
} from "../../packages/persistence/src/attempts.ts";
import { withoutRecordedPromptSuffixes } from "../../packages/persistence/src/repository-admission.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const BASE = "Write the pull request description.";
const CONTEXT = "The repository is MarkTripoli/bakery on GitHub.";
const REFUSAL =
  "The answer does not fit the document kind this step has to write, so it was not saved. Walkthrough must be a URL or explicitly say not requested.";

type Recorded = { sql: string; params: readonly unknown[] };

function fakeStore(row: { input: unknown; dispatch: unknown }) {
  const writes: Recorded[] = [];
  const transaction = {
    query(sql: string, params: readonly unknown[] = []) {
      if (sql.trimStart().startsWith("select")) {
        return Promise.resolve({
          rows: [{ ...row, runStepId: "step-1" }],
          rowCount: 1,
        });
      }
      writes.push({ sql, params });
      if (sql.includes("bakery.run_steps")) {
        row.dispatch = {
          ...(row.dispatch as Record<string, unknown>),
          [params[2] as string]: params[3],
        };
      } else {
        row.input = {
          ...(row.input as Record<string, unknown>),
          prompt: params[2],
        };
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  } as unknown as PgTransactionClient;
  return { transaction, writes, row };
}

test("a retried document step reads the refusal its last answer got", async () => {
  const store = fakeStore({
    input: { prompt: `${BASE}\n\n${CONTEXT}`, revision: "abc" },
    dispatch: { pullRequestDescriptionContext: CONTEXT },
  });
  const carried = await carryDocumentRefusalIntoRetry(store.transaction, {
    organizationId: "org",
    jobId: "job",
    refusal: REFUSAL,
  });
  assertEquals(carried, true);
  const input = store.row.input as { prompt: string; revision: string };
  assertEquals(
    input.prompt,
    `${BASE}\n\n${CONTEXT}\n\n${documentRefusalPrompt(REFUSAL)}`,
  );
  assert(input.prompt.endsWith(REFUSAL));
  assertEquals(input.revision, "abc");
  assertEquals(
    (store.row.dispatch as Record<string, unknown>).documentRefusal,
    documentRefusalPrompt(REFUSAL),
  );
});

test("a second refusal replaces the first instead of stacking", async () => {
  const store = fakeStore({
    input: { prompt: BASE },
    dispatch: {},
  });
  const options = { organizationId: "org", jobId: "job" };
  await carryDocumentRefusalIntoRetry(store.transaction, {
    ...options,
    refusal: "first refusal",
  });
  await carryDocumentRefusalIntoRetry(store.transaction, {
    ...options,
    refusal: "second refusal",
  });
  assertEquals(
    (store.row.input as { prompt: string }).prompt,
    `${BASE}\n\n${documentRefusalPrompt("second refusal")}`,
  );
});

test("admission strips the refusal and the other recorded suffixes back to the frozen prompt", async () => {
  const store = fakeStore({
    input: { prompt: `${BASE}\n\n${CONTEXT}` },
    dispatch: { pullRequestDescriptionContext: CONTEXT },
  });
  await carryDocumentRefusalIntoRetry(store.transaction, {
    organizationId: "org",
    jobId: "job",
    refusal: REFUSAL,
  });
  assertEquals(
    withoutRecordedPromptSuffixes(
      store.row.input as object,
      store.row.dispatch,
    ),
    { prompt: BASE },
  );
});

test("a job without a prompt is left alone", async () => {
  const store = fakeStore({ input: { command: "x" }, dispatch: {} });
  assertEquals(
    await carryDocumentRefusalIntoRetry(store.transaction, {
      organizationId: "org",
      jobId: "job",
      refusal: REFUSAL,
    }),
    false,
  );
  assertEquals(store.writes.length, 0);
});
