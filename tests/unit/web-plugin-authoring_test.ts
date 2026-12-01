import { assert, assertEquals } from "@std/assert";
import {
  authoringOutcome,
  checkAuthoringForm,
  DEFAULT_BUDGET,
  DEFAULT_TRIES,
  lastCheckProblems,
  newPermissions,
  normalizeBudget,
  passedTry,
  plainProblem,
} from "../../apps/web/src/app/plugin-authoring.ts";
import {
  authoringRunOf,
  type PluginVersion,
} from "../../apps/web/src/app/plugins.ts";
import type { PluginAuthoringRunResponse } from "../../apps/web/src/api/client.ts";

const run = (
  overrides: Record<string, unknown> = {},
): PluginAuthoringRunResponse => ({
  id: "00000000-0000-4000-8000-000000000001",
  status: "succeeded",
  maxAttempts: 3,
  budgetUsd: "2.00",
  spentUsd: "0.420000",
  basePluginInstallId: null,
  attempts: [],
  events: [],
  ...overrides,
} as unknown as PluginAuthoringRunResponse);

const attempt = (
  attemptNumber: number,
  outcome: "checked" | "passed" | "failed",
  diagnostics: unknown[] = [],
) => ({ attemptNumber, outcome, diagnostics });

Deno.test("the defaults are two dollars and three tries", () => {
  assertEquals(DEFAULT_BUDGET, "2.00");
  assertEquals(DEFAULT_TRIES, 3);
});

Deno.test("a spend limit is read from plain money and kept inside the server's range", () => {
  assertEquals(normalizeBudget("2"), "2");
  assertEquals(normalizeBudget(" $2.50 "), "2.50");
  assertEquals(normalizeBudget("0.000001"), "0.000001");
  assertEquals(normalizeBudget("200"), "200");
  assertEquals(normalizeBudget("007"), "7");
  assertEquals(normalizeBudget("200.01"), null);
  assertEquals(normalizeBudget("0"), null);
  assertEquals(normalizeBudget("-1"), null);
  assertEquals(normalizeBudget("1.1234567"), null);
  assertEquals(normalizeBudget("two"), null);
  assertEquals(normalizeBudget(""), null);
});

Deno.test("the form needs a request and at least one thing the plugin may do", () => {
  const empty = checkAuthoringForm({
    request: "   ",
    capabilities: [],
    budget: "2.00",
    tries: 3,
  });
  assertEquals(empty, {
    ok: false,
    errors: { request: "empty", capabilities: "none" },
  });
  const badBudget = checkAuthoringForm({
    request: "Remind me",
    capabilities: ["state.read"],
    budget: "lots",
    tries: 3,
  });
  assertEquals(badBudget, { ok: false, errors: { budget: "invalid" } });
});

Deno.test("a good form becomes the request the server takes, in the contract's order of permissions", () => {
  const checked = checkAuthoringForm({
    request: "  Remind me about renewals  ",
    capabilities: ["tools.invoke", "state.read"],
    budget: "$3",
    tries: 2,
  });
  assertEquals(checked, {
    ok: true,
    input: {
      request: "Remind me about renewals",
      authorizedCapabilities: ["state.read", "tools.invoke"],
      budgetUsd: "3",
      maxAttempts: 2,
    },
  });
});

Deno.test("a revision names the install it changes", () => {
  const checked = checkAuthoringForm({
    request: "Also add a panel",
    capabilities: ["ui.panel"],
    budget: "2.00",
    tries: 3,
  }, "00000000-0000-4000-8000-0000000000aa");
  assert(checked.ok);
  assertEquals(checked.input.installId, "00000000-0000-4000-8000-0000000000aa");
});

Deno.test("each way a run ends has its own outcome", () => {
  assertEquals(authoringOutcome(run()), "ready");
  assertEquals(
    authoringOutcome(
      run({ basePluginInstallId: "00000000-0000-4000-8000-0000000000aa" }),
    ),
    "updated",
  );
  assertEquals(authoringOutcome(run({ status: "unchanged" })), "unchanged");
  assertEquals(authoringOutcome(run({ status: "blocked" })), "blocked");
  assertEquals(
    authoringOutcome(run({ status: "budget_exhausted" })),
    "budget",
  );
  assertEquals(authoringOutcome(run({ status: "interrupted" })), "interrupted");
  assertEquals(authoringOutcome(run({ status: "running" })), "running");
});

Deno.test("a run blocked after the plugin was tried out and taken off again says so", () => {
  const compensated = run({
    status: "blocked",
    events: [{ kind: "published" }, { kind: "compensated" }],
  });
  assertEquals(authoringOutcome(compensated), "rolledBack");
  const revisionBack = run({
    status: "blocked",
    events: [{ kind: "published" }, { kind: "rolled_back" }],
  });
  assertEquals(authoringOutcome(revisionBack), "rolledBack");
});

Deno.test("the try that passed is counted out of the tries allowed", () => {
  assertEquals(
    passedTry(run({
      attempts: [attempt(1, "failed"), attempt(2, "passed")],
    })),
    { tried: 2, of: 3 },
  );
  assertEquals(
    passedTry(run({
      maxAttempts: 2,
      attempts: [attempt(1, "failed"), attempt(2, "failed")],
    })),
    { tried: 2, of: 2 },
  );
});

Deno.test("the problems shown are the last try's, as plain sentences without repeats", () => {
  const blocked = run({
    status: "blocked",
    attempts: [
      attempt(1, "failed", ["old problem"]),
      attempt(2, "failed", [
        "manifest asks for ui.page",
        { message: "page file is missing" },
        "manifest asks for ui.page",
        { code: 7 },
      ]),
    ],
  });
  assertEquals(lastCheckProblems(blocked), [
    "manifest asks for ui.page",
    "page file is missing",
    '{"code":7}',
  ]);
  assertEquals(lastCheckProblems(run()), []);
});

Deno.test("a permission id in a problem is said as the name the person ticked", () => {
  const nameOf = (capability: string) => `name of ${capability}`;
  assertEquals(
    plainProblem("asks for ui.page and jobs.schedule", nameOf),
    "asks for “name of ui.page” and “name of jobs.schedule”",
  );
  assertEquals(
    plainProblem("the page file is missing", nameOf),
    "the page file is missing",
  );
});

Deno.test("a version knows the run that wrote it only when Bakery wrote it", () => {
  const version = (
    sourceEvidence: unknown,
  ) => ({ sourceEvidence } as unknown as PluginVersion);
  assertEquals(
    authoringRunOf(version({ kind: "plugin-authoring", runId: "run-1" })),
    "run-1",
  );
  assertEquals(authoringRunOf(version({ kind: "git", runId: "run-1" })), null);
  assertEquals(authoringRunOf(version({ kind: "plugin-authoring" })), null);
  assertEquals(authoringRunOf(version(null)), null);
});

Deno.test("only permissions ticked now that were not there before are new", () => {
  assertEquals(
    newPermissions(["state.read"], ["tools.invoke", "state.read", "ui.panel"]),
    ["ui.panel", "tools.invoke"],
  );
  assertEquals(newPermissions(["state.read"], ["state.read"]), []);
});
