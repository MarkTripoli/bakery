import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  carryDocumentRefusalIntoRetry,
  documentRefusalPrompt,
  documentRefusalsPrompt,
  refusalOfRetiredStep,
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
          [params[4] as string]: JSON.parse(params[5] as string),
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

test("a third attempt is told every earlier refusal once, newest last, without stacking the old note", async () => {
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
  await carryDocumentRefusalIntoRetry(store.transaction, {
    ...options,
    refusal: "first refusal",
  });
  const note = documentRefusalsPrompt(["second refusal", "first refusal"]);
  assertEquals(
    (store.row.input as { prompt: string }).prompt,
    `${BASE}\n\n${note}`,
  );
  assert(note.includes("- second refusal\n- first refusal"));
  assertEquals(
    withoutRecordedPromptSuffixes(
      store.row.input as object,
      store.row.dispatch,
    ),
    { prompt: BASE },
  );
});

test("a refusal carried from a retired step is kept when the next one arrives", async () => {
  const store = fakeStore({
    input: { prompt: `${BASE}\n\n${documentRefusalPrompt("old refusal")}` },
    dispatch: { documentRefusal: documentRefusalPrompt("old refusal") },
  });
  await carryDocumentRefusalIntoRetry(store.transaction, {
    organizationId: "org",
    jobId: "job",
    refusal: "new refusal",
  });
  assertEquals(
    (store.row.input as { prompt: string }).prompt,
    `${BASE}\n\n${documentRefusalsPrompt(["old refusal", "new refusal"])}`,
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

function retiredStepStore(
  rows: readonly {
    code: unknown;
    detail: unknown;
    dispatch?: unknown;
    currentIteration?: unknown;
  }[],
) {
  const params: unknown[][] = [];
  const transaction = {
    query(_sql: string, values: readonly unknown[] = []) {
      params.push([...values]);
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  return { transaction, params };
}

const STEP = { organizationId: "org", runId: "run", runStepId: "step" };

test("a step retried from the run page after a refusal reads that refusal", async () => {
  const store = retiredStepStore([
    { code: "FREEFORM_DOCUMENT_REFUSED", detail: REFUSAL, currentIteration: 0 },
  ]);
  assertEquals(
    await refusalOfRetiredStep(store.transaction, STEP),
    { note: documentRefusalPrompt(REFUSAL), refusals: [REFUSAL] },
  );
  assertEquals(store.params, [["org", "run", "step"]]);
});

test("a step retried after two refusals and then retired keeps both refusals", async () => {
  const carried = fakeStore({ input: { prompt: BASE }, dispatch: {} });
  const options = { organizationId: "org", jobId: "job" };
  await carryDocumentRefusalIntoRetry(carried.transaction, {
    ...options,
    refusal: "first refusal",
  });
  await carryDocumentRefusalIntoRetry(carried.transaction, {
    ...options,
    refusal: "second refusal",
  });
  const store = retiredStepStore([
    {
      code: "FREEFORM_DOCUMENT_REFUSED",
      detail: "third refusal",
      dispatch: carried.row.dispatch,
      currentIteration: 0,
    },
  ]);
  const refusals = ["first refusal", "second refusal", "third refusal"];
  assertEquals(
    await refusalOfRetiredStep(store.transaction, STEP),
    { note: documentRefusalsPrompt(refusals), refusals },
  );
});

test("a step whose last retired try failed another way, or never retried, gets no refusal", async () => {
  for (
    const rows of [
      [],
      [{ code: "HARNESS_TIMEOUT", detail: "took too long" }],
      [{ code: "FREEFORM_DOCUMENT_REFUSED", detail: " " }],
    ]
  ) {
    assertEquals(
      await refusalOfRetiredStep(retiredStepStore(rows).transaction, STEP),
      undefined,
    );
  }
});

test("admission strips a carried step refusal after the description context", () => {
  const note = documentRefusalPrompt(REFUSAL);
  assertEquals(
    withoutRecordedPromptSuffixes(
      { prompt: `${BASE}\n\n${CONTEXT}\n\n${note}` },
      { pullRequestDescriptionContext: CONTEXT, documentRefusal: note },
    ),
    { prompt: BASE },
  );
});

test("only the first dispatch after a retry reads the retired refusal, not a later iteration of the same step", async () => {
  for (const currentIteration of [1, 3, null]) {
    assertEquals(
      await refusalOfRetiredStep(
        retiredStepStore([
          {
            code: "FREEFORM_DOCUMENT_REFUSED",
            detail: REFUSAL,
            currentIteration,
          },
        ]).transaction,
        STEP,
      ),
      undefined,
    );
  }
});
