import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  CHECK_POLICY_COMMAND_LIMIT,
  CI_CHECK_LANES,
  detectCiLaneCommands,
} from "../../apps/server/src/modules/projects/ci-check-lanes.ts";
import { deriveRepositoryInspectionConfig } from "../../apps/server/src/modules/projects/repository-inspect.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const REPOSITORY_ROOT = new URL("../../", import.meta.url).pathname;

const ALL_SCRIPTS = {
  scripts: Object.fromEntries(
    CI_CHECK_LANES.map((lane) => [lane.script, "node x.ts"]),
  ),
};

test("a manifest with the PR CI scripts gives the rails and provider lanes", () => {
  assertEquals(detectCiLaneCommands([], ALL_SCRIPTS), [
    { id: "rails", argv: ["pnpm", "test:rails"] },
    {
      id: "rails-integration-boundaries",
      argv: ["pnpm", "rails:integration-boundaries"],
    },
    {
      id: "rails-provider-literals",
      argv: ["pnpm", "rails:provider-literals"],
    },
    { id: "provider-conformance", argv: ["pnpm", "test:provider"] },
  ]);
});

test("a manifest without the scripts, or a malformed one, gives no lane", () => {
  assertEquals(detectCiLaneCommands([], { scripts: { lint: "x" } }), []);
  assertEquals(detectCiLaneCommands([], {}), []);
  assertEquals(detectCiLaneCommands([], null), []);
  assertEquals(detectCiLaneCommands([], undefined), []);
  assertEquals(detectCiLaneCommands([], { scripts: ["test:rails"] }), []);
  assertEquals(detectCiLaneCommands([], { scripts: { "test:rails": 1 } }), []);
});

test("a lane the policy already runs, by id or by script, is not added twice", () => {
  const detected = detectCiLaneCommands(
    [
      { id: "rails", argv: ["true"] },
      { id: "providers", argv: ["pnpm", "test:provider"] },
    ],
    ALL_SCRIPTS,
  );
  assertEquals(detected.map((command) => command.id), [
    "rails-integration-boundaries",
    "rails-provider-literals",
  ]);
});

test("lanes stop at the policy command limit", () => {
  const commands = Array.from(
    { length: CHECK_POLICY_COMMAND_LIMIT - 2 },
    (_, index) => ({ id: `c${index}`, argv: ["true"] }),
  );
  assertEquals(
    detectCiLaneCommands(commands, ALL_SCRIPTS).map((command) => command.id),
    ["rails", "rails-integration-boundaries"],
  );
});

test("every lane script is one that PR CI runs and the repository defines", async () => {
  const workflow = await readFile(
    `${REPOSITORY_ROOT}.github/workflows/ci.yml`,
    "utf8",
  );
  const manifest = JSON.parse(
    await readFile(`${REPOSITORY_ROOT}package.json`, "utf8"),
  ) as { scripts: Record<string, string> };
  for (const lane of CI_CHECK_LANES) {
    assert(
      workflow.includes(`run: pnpm ${lane.script}`),
      `ci.yml must run pnpm ${lane.script}`,
    );
    assert(
      typeof manifest.scripts[lane.script] === "string",
      `package.json must define ${lane.script}`,
    );
  }
});

function baselineWith(commandIds: readonly string[]) {
  return {
    schemaVersion: 1 as const,
    workflow: { kind: "fixed" as const },
    branches: { base: "main", allowedPatterns: ["feature/*"] },
    worktree: { root: ".bakery/worktrees" },
    fixedPolicy: {
      schemaVersion: 1 as const,
      commands: commandIds.map((id) => ({ id, argv: ["true"] })),
      allowedEffects: ["evidence_only"] as const,
      lockedConfiguration: { branches: true, worktree: true, checker: true },
      decisions: commandIds.map((commandId) => ({
        commandId,
        mode: "require" as const,
      })),
    },
  };
}

function envelopeWithManifest(manifest: unknown) {
  return {
    source: { skipped: { count: 0, entries: [] } },
    entries: [{
      path: "package.json",
      mode: "100644",
      contentBase64: btoa(JSON.stringify(manifest)),
    }],
  } as unknown as Parameters<typeof deriveRepositoryInspectionConfig>[1];
}

test("a manifest with test:rails yields the rails command as a required decision", () => {
  const policy = deriveRepositoryInspectionConfig(
    baselineWith(["lint"]),
    envelopeWithManifest(ALL_SCRIPTS),
  ).fixedPolicy!;
  assertEquals(policy.commands.map((command) => command.id), [
    "lint",
    "rails",
    "rails-integration-boundaries",
    "rails-provider-literals",
    "provider-conformance",
  ]);
  assertEquals(
    policy.commands.find((command) => command.id === "rails")?.argv,
    ["pnpm", "test:rails"],
  );
  assertEquals(
    policy.decisions.map((decision) => [decision.commandId, decision.mode]),
    policy.commands.map((command) => [command.id, "require"]),
  );
});

test("the derived policy stops adding lanes at the policy command limit", () => {
  const filler = Array.from(
    { length: CHECK_POLICY_COMMAND_LIMIT - 1 },
    (_, index) => `c${index}`,
  );
  const policy = deriveRepositoryInspectionConfig(
    baselineWith(filler),
    envelopeWithManifest(ALL_SCRIPTS),
  ).fixedPolicy!;
  assertEquals(policy.commands.length, CHECK_POLICY_COMMAND_LIMIT);
  assertEquals(policy.commands.at(-1)?.id, "rails");
  assertEquals(policy.decisions.length, CHECK_POLICY_COMMAND_LIMIT);
});

test(
  "a failing rails lane fails the check before any push",
  { timeout: 120_000 },
  async () => {
    const run = await runCheckExecutor({
      scratch: await committedScratch({ "candidate.txt": "change\n" }),
      commands: [
        { id: "rails", argv: ["/bin/sh", "-c", "exit 1"] },
        { id: "provider-conformance", argv: ["/bin/sh", "-c", "exit 0"] },
      ],
    });
    try {
      const result = completedResult(run.outcome);
      assertEquals(result.allRequired, false);
      assertEquals(result.failedCheckIds.length, 1);
      assertEquals(evidenceOf(run.publications, "rails").result, "failed");
      assertEquals(
        evidenceOf(run.publications, "provider-conformance").result,
        "passed",
      );
    } finally {
      await disposeRun(run);
    }
  },
);
