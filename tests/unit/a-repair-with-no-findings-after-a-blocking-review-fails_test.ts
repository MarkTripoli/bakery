import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import {
  REPAIR_FINDINGS_MISSING_CODE,
  repairStepWithoutFindings,
} from "../../apps/server/src/modules/workflow-adapter/repair-findings-guard.ts";
import { endReasonLine } from "../../apps/web/src/pages/task-run-end-reason.ts";

const blocker = {
  fingerprint: "f1",
  severity: "blocker",
  blocking: true,
  path: "a.ts",
  line: 1,
  detail: "The pin test still copies the old digests.",
};

const repair = (findings: unknown) => ({
  kind: "action",
  key: "verification_fix@3.fix_the_verification_findings",
  action: "harness.repair",
  input: { revision: "44ba0df", findings, failedChecks: [] },
});

test("a repair given no findings while the last review blocked is named so the run fails (#2175)", () => {
  const step = repair([]);
  assertEquals(
    repairStepWithoutFindings([step], { blockingFindings: [blocker] }),
    step,
  );
});

test("a repair given the blocking findings runs (#2175)", () => {
  assertEquals(
    repairStepWithoutFindings([repair([blocker])], {
      blockingFindings: [blocker],
    }),
    undefined,
  );
});

test("a repair with no findings after a review that did not block runs on its other evidence (#2175)", () => {
  assertEquals(
    repairStepWithoutFindings([repair([])], { blockingFindings: [] }),
    undefined,
  );
  assertEquals(repairStepWithoutFindings([repair([])], undefined), undefined);
});

test("a step that is not a repair is never stopped by the findings guard (#2175)", () => {
  assertEquals(
    repairStepWithoutFindings([{
      kind: "action",
      key: "verification",
      action: "agent.freeform",
      input: { findings: [] },
    }], { blockingFindings: [blocker] }),
    undefined,
  );
});

test("the run page says a fix step got no findings after a blocking review (#2175)", () => {
  const messages = english as Record<string, string>;
  const t = (key: string, values?: Record<string, string | number>): string =>
    (messages[key] ?? key).replace(
      /\{(\w+)\}/g,
      (_, name: string) => String(values?.[name] ?? ""),
    );
  assertEquals(
    endReasonLine(t, "failed", { code: REPAIR_FINDINGS_MISSING_CODE }),
    "Why it failed: a fix step was given no findings although the last review asked for changes, so it would have changed nothing",
  );
});
