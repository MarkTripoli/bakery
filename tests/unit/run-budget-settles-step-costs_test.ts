import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  formatMicroUsd,
  parseMicroUsd,
  readRunBudgetSummary,
  runBudgetWithUnreservedUsage,
} from "../../apps/server/src/modules/work/budget.ts";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const RUN = "00000000-0000-4000-8000-0000000000b1";
const ACCOUNT = "00000000-0000-4000-8000-0000000000c1";

type StepUsage = Readonly<{ costUsd: string | null }>;

type AccountRow = Readonly<{
  reservedUsd: string;
  settledUsd: string;
  heldIntents: number;
}>;

function ledgerTransaction(
  steps: readonly StepUsage[],
  account: AccountRow | null = null,
) {
  const queries: string[] = [];
  return {
    queries,
    transaction: {
      query: (sql: string) => {
        queries.push(sql);
        if (sql.includes("from bakery.budget_accounts")) {
          return Promise.resolve({
            rows: account === null ? [] : [{
              id: ACCOUNT,
              scope: "run",
              runId: RUN,
              periodStart: new Date("2026-12-21T00:00:00.000Z"),
              periodEnd: new Date("2026-12-21T06:00:00.000Z"),
              limitUsd: "20",
              reservedUsd: account.reservedUsd,
              settledUsd: account.settledUsd,
              unknownCount: String(account.heldIntents),
            }],
          });
        }
        if (sql.includes("from bakery.usage_records")) {
          const costed = steps.flatMap((step) =>
            step.costUsd === null ? [] : [parseMicroUsd(step.costUsd)]
          );
          return Promise.resolve({
            rows: [{
              costUsd: formatMicroUsd(
                costed.reduce((sum, cost) => sum + cost, 0n),
              ),
              unknownCount: String(steps.length - costed.length),
              recordCount: String(steps.length),
            }],
          });
        }
        return Promise.resolve({ rows: [] });
      },
    } as never,
  };
}

async function budgetOf(
  steps: readonly StepUsage[],
  account: AccountRow | null = null,
) {
  const { transaction } = ledgerTransaction(steps, account);
  return (await readRunBudgetSummary(transaction, {
    organizationId: ORG,
    runId: RUN,
    limitUsd: "20",
  })).run;
}

test("a run whose steps report $0.03 and $0.86 shows $0.89 settled (#2294)", async () => {
  const budget = await budgetOf([{ costUsd: "0.03" }, { costUsd: "0.86" }]);
  assertEquals(budget.settledUsd, "0.89");
  assertEquals(budget.reservedUsd, "0");
  assertEquals(budget.availableUsd, "19.11");
  assertEquals(budget.unknownCount, 0);
});

test("the run total is the sum of its step costs on top of the ledger (#2294)", async () => {
  const budget = await budgetOf(
    [{ costUsd: "0.03" }, { costUsd: "0.86" }],
    { reservedUsd: "1", settledUsd: "0.5", heldIntents: 0 },
  );
  assertEquals(budget.settledUsd, "1.39");
  assertEquals(budget.reservedUsd, "1");
  assertEquals(budget.availableUsd, "17.61");
  assertEquals(budget.unknownCount, 0);
  assertEquals(budget.periodStart, "2026-12-21T00:00:00.000Z");
});

test("a step that reports no cost makes the budget unknown, not $0 (#2294)", async () => {
  const silent = await budgetOf([{ costUsd: null }]);
  assertEquals(silent.settledUsd, "0");
  assertEquals(silent.unknownCount, 1);
  const mixed = await budgetOf(
    [{ costUsd: "0.03" }, { costUsd: null }],
    { reservedUsd: "0", settledUsd: "0", heldIntents: 1 },
  );
  assertEquals(mixed.settledUsd, "0.03");
  assertEquals(mixed.unknownCount, 2);
});

test("a run with no ledger and no usage still reads as unknown", async () => {
  const budget = await budgetOf([]);
  assertEquals(budget.settledUsd, "0");
  assertEquals(budget.availableUsd, "20");
  assertEquals(budget.unknownCount, 1);
  assertEquals(budget.periodStart, null);
});

test("the run budget reads only usage that never reached a reservation", async () => {
  const { transaction, queries } = ledgerTransaction([]);
  await readRunBudgetSummary(transaction, {
    organizationId: ORG,
    runId: RUN,
    limitUsd: "20",
  });
  const usageQuery = queries.find((sql) =>
    sql.includes("from bakery.usage_records")
  );
  assertEquals(
    usageQuery?.includes("usage.budget_reservation_id is null"),
    true,
  );
});

test("unreserved spend beyond the limit leaves nothing available", () => {
  const budget = runBudgetWithUnreservedUsage(null, RUN, "1", {
    costUsd: "1.25",
    unknownCount: 0,
    recordCount: 2,
  }).run;
  assertEquals(budget.settledUsd, "1.25");
  assertEquals(budget.availableUsd, "0");
  assertEquals(budget.unknownCount, 0);
});
