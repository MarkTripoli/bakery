import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  CHECK_REASON_RESULTS,
  deriveCheckVerdict,
} from "../../packages/contracts/src/check-evidence.ts";
import {
  isGonePnpmScript,
  pnpmScriptCall,
  type ScriptPresence,
} from "../../apps/worker/src/check-script-presence.ts";
import { evaluateCandidateChecks } from "../../apps/server/src/modules/delivery/verdict.ts";
import { reasonSentence } from "../../apps/web/src/pages/task-delivery/check-copy.ts";
import en from "../../packages/i18n/locales/en.json" with { type: "json" };

const presence = (
  scripts: readonly string[] | null,
  bins: readonly string[] = [],
): ScriptPresence => ({
  scripts: scripts === null ? null : new Set(scripts),
  hasBin: (name) => bins.includes(name),
});

test("a pnpm script present in package.json is not flagged and runs", async () => {
  const scripts = presence(["lint", "ui:architecture:check"]);
  for (
    const argv of [
      ["pnpm", "lint"],
      ["pnpm", "run", "lint"],
      ["corepack", "pnpm", "ui:architecture:check"],
      ["/usr/bin/pnpm", "run-script", "lint", "--", "--fix"],
    ]
  ) {
    assertFalse(await isGonePnpmScript(argv, scripts), argv.join(" "));
  }
});

test("a pnpm script missing from package.json is flagged", async () => {
  const scripts = presence(["lint"]);
  for (
    const argv of [
      ["corepack", "pnpm", "ui:architecture:check"],
      ["pnpm", "run", "ui:architecture:check"],
      ["pnpm", "run", "eslint"],
    ]
  ) {
    assert(await isGonePnpmScript(argv, scripts), argv.join(" "));
  }
});

test("pnpm built-ins, flags, bins and other tools are never flagged", async () => {
  const scripts = presence([], ["tsc"]);
  for (
    const argv of [
      ["pnpm", "install", "--frozen-lockfile"],
      ["corepack", "pnpm", "install"],
      ["pnpm", "exec", "tsc"],
      ["pnpm", "dlx", "prettier"],
      ["pnpm", "--filter", "web", "lint"],
      ["pnpm", "-r", "test"],
      ["pnpm", "test"],
      ["pnpm", "tsc"],
      ["pnpm"],
      ["npm", "run", "gone"],
      ["corepack", "enable"],
      ["sh", "-c", "pnpm gone"],
    ]
  ) {
    assertFalse(await isGonePnpmScript(argv, scripts), argv.join(" "));
  }
  assertEquals(pnpmScriptCall(["pnpm", "install"]), null);
  assertEquals(pnpmScriptCall(["pnpm", "run", "x"]), {
    script: "x",
    explicitRun: true,
  });
});

test("an unreadable package.json flags nothing", async () => {
  assertFalse(await isGonePnpmScript(["pnpm", "run", "gone"], presence(null)));
});

test("command_missing is unavailable, never passed, and does not block the verdict", () => {
  assertEquals(CHECK_REASON_RESULTS.command_missing, "unavailable");
  const decisions = [
    { commandId: "ui-rules", mode: "require" as const },
    { commandId: "unit", mode: "require" as const },
  ];
  const skipped = {
    checkRunId: "skipped-row",
    checkId: "ui-rules",
    result: "unavailable" as const,
    reason: "command_missing" as const,
  };
  const passed = {
    checkRunId: "passed-row",
    checkId: "unit",
    result: "passed" as const,
    reason: "verified" as const,
  };
  assertEquals(deriveCheckVerdict([skipped, passed], decisions), {
    allRequired: true,
    failedCheckIds: [],
  });
  assertEquals(
    deriveCheckVerdict([skipped, {
      ...passed,
      result: "failed" as const,
      reason: "exit_nonzero" as const,
    }], decisions),
    { allRequired: false, failedCheckIds: ["passed-row"] },
  );
  assertFalse(
    deriveCheckVerdict([
      { ...skipped, reason: "tool_missing" as const },
      passed,
    ], decisions).allRequired,
  );
});

test("the delivery verdict shows a gone command as not blocking with its reason", () => {
  const row = {
    id: "row-1",
    kind: "command" as const,
    checkId: "ui-rules",
    result: "unavailable" as const,
    reason: "command_missing" as const,
  };
  const verdict = evaluateCandidateChecks({
    requirements: [{ kind: "command", checkId: "ui-rules", mode: "require" }],
    rows: [row as never],
    current: {} as never,
  });
  assertFalse(verdict.blocked);
  assertEquals(
    verdict.evaluations.map((
      { status, reason, blocking },
    ) => [status, reason, blocking]),
    [["not_blocking", "command_missing", false]],
  );
});

test("the check row says the command is gone in plain words", () => {
  const sentence = reasonSentence("command_missing");
  assert(sentence !== null);
  assertEquals(
    (en as Record<string, string>)[sentence.key],
    "This check's command is gone from the repository.",
  );
});
