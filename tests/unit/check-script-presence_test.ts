import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  CHECK_REASON_RESULTS,
  deriveCheckVerdict,
} from "../../packages/contracts/src/check-evidence.ts";
import {
  binPathInside,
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

test("command_missing is unavailable, never passed, and blocks a required check", () => {
  assertEquals(CHECK_REASON_RESULTS.command_missing, "unavailable");
  const decisions = [
    { commandId: "ui-rules", mode: "require" as const },
    { commandId: "unit", mode: "require" as const },
  ];
  assertEquals(
    deriveCheckVerdict([
      { checkRunId: "gone-row", checkId: "ui-rules", result: "unavailable" },
      { checkRunId: "passed-row", checkId: "unit", result: "passed" },
    ], decisions),
    { allRequired: false, failedCheckIds: ["gone-row"] },
  );
});

test("the delivery verdict blocks on a gone command and keeps its reason", () => {
  const verdict = evaluateCandidateChecks({
    requirements: [{ kind: "command", checkId: "ui-rules", mode: "require" }],
    rows: [
      {
        id: "row-1",
        kind: "command",
        checkId: "ui-rules",
        result: "unavailable",
        reason: "command_missing",
      } as never,
    ],
    current: {} as never,
  });
  assert(verdict.blocked);
  assertEquals(
    verdict.evaluations.map(({ status, reason, blocking }) => [
      status,
      reason,
      blocking,
    ]),
    [["unavailable", "command_missing", true]],
  );
});

test("the check row says the command is gone in plain words", () => {
  const sentence = reasonSentence("command_missing");
  assert(sentence !== null);
  assertEquals(
    (en as Record<string, string>)[sentence.key],
    "This check's command is gone from the repository. Update the check in Settings > Repository rules.",
  );
});

test("a bin name that could leave the checkout is never looked up", () => {
  for (const name of ["../x", "a/b", "a\\b", ".", "..", ""]) {
    assertEquals(binPathInside("/work/checkout", name), null, name);
  }
  assertEquals(
    binPathInside("/work/checkout", "tsc"),
    "/work/checkout/node_modules/.bin/tsc",
  );
});
