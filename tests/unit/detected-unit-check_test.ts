import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  DETECTED_UNIT_CHECK_ID,
  deriveRepositoryInspectionConfig,
  detectUnitTestCommand,
} from "../../apps/server/src/modules/projects/repository-inspect.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  enforceWorkerFixedPolicy,
  NativeExecutorError,
} from "../../apps/worker/src/executor.ts";
import {
  changedTestLane,
  selectChangedTests,
} from "../../apps/worker/src/check-changed-tests.ts";
import {
  evidenceInputOf,
  type VerificationEvidence,
  verificationEvidenceGaps,
  verificationEvidencePrompt,
} from "../../apps/server/src/modules/delivery/verification-evidence.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import {
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
} from "../helpers/deterministic-checks/runner-fixture.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";

const REPOSITORY_ROOT = new URL("../../", import.meta.url).pathname;

const GUARD_TEST = "tests/unit/deliver-templates_test.ts";

const TEMPLATE_SOURCE = "packages/contracts/src/deliver-templates.ts";

const WITH_SCRIPT = {
  scripts: { "test:unit": "node scripts/run-tests.ts unit" },
};

test("a package.json with a test:unit script gives a detected unit check", () => {
  assertEquals(
    detectUnitTestCommand(
      [{ id: "lint", argv: ["pnpm", "lint"] }],
      WITH_SCRIPT,
    ),
    {
      id: DETECTED_UNIT_CHECK_ID,
      argv: ["pnpm", "test:unit"],
    },
  );
});

test("no test:unit script, no package.json or a malformed scripts field gives no detected check", () => {
  const commands = [{ id: "lint", argv: ["pnpm", "lint"] }];
  assertEquals(
    detectUnitTestCommand(commands, { scripts: { lint: "x" } }),
    undefined,
  );
  assertEquals(detectUnitTestCommand(commands, {}), undefined);
  assertEquals(detectUnitTestCommand(commands, null), undefined);
  assertEquals(detectUnitTestCommand(commands, undefined), undefined);
  assertEquals(
    detectUnitTestCommand(commands, { scripts: ["test:unit"] }),
    undefined,
  );
  assertEquals(
    detectUnitTestCommand(commands, { scripts: { "test:unit": 1 } }),
    undefined,
  );
});

test("a policy command that already runs test:unit, or already holds the id, gives no duplicate", () => {
  assertEquals(
    detectUnitTestCommand(
      [{ id: "tests", argv: ["pnpm", "test:unit"] }],
      WITH_SCRIPT,
    ),
    undefined,
  );
  assertEquals(
    detectUnitTestCommand(
      [{ id: DETECTED_UNIT_CHECK_ID, argv: ["true"] }],
      WITH_SCRIPT,
    ),
    undefined,
  );
});

test("a full policy gets no detected check", () => {
  const commands = Array.from({ length: 32 }, (_, index) => ({
    id: `c${index}`,
    argv: ["true"],
  }));
  assertEquals(detectUnitTestCommand(commands, WITH_SCRIPT), undefined);
});

const FIXED_BASELINE = {
  schemaVersion: 1 as const,
  workflow: { kind: "fixed" as const },
  branches: { base: "main", allowedPatterns: ["feature/*"] },
  worktree: { root: ".bakery/worktrees" },
  fixedPolicy: {
    schemaVersion: 1 as const,
    commands: [{ id: "lint", argv: ["pnpm", "lint"] }],
    allowedEffects: ["evidence_only"] as const,
    lockedConfiguration: { branches: true, worktree: true, checker: true },
    decisions: [{ commandId: "lint", mode: "require" as const }],
  },
};

function envelopeWith(manifest: unknown) {
  return {
    source: { skipped: { count: 0, entries: [] } },
    entries: [{
      path: "package.json",
      mode: "100644",
      contentBase64: btoa(JSON.stringify(manifest)),
    }],
  } as unknown as Parameters<typeof deriveRepositoryInspectionConfig>[1];
}

async function admission(
  config: ReturnType<typeof deriveRepositoryInspectionConfig>,
  checks: string[],
): Promise<JobAssignment> {
  assert(config.fixedPolicy !== undefined, "the config must carry a policy");
  return {
    action: "quality.check",
    input: {
      checks,
      revision: "1".repeat(40),
      repositoryProfile: {
        organizationId: crypto.randomUUID(),
        applicationId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 2,
        digest: await sha256Hex(canonicalJson(config)),
        config,
        observationId: crypto.randomUUID(),
        observationDigest: "a".repeat(64),
        baseSha: "b".repeat(40),
        fixedPolicyDigest: await sha256Hex(canonicalJson(config.fixedPolicy)),
        trustedCheckerConfigDigest: config.fixedPolicy.trustedChecker
          .configDigest,
      },
    },
  } as unknown as JobAssignment;
}

test("a profile with no fixed policy gets one holding the required detected unit check", async () => {
  const { fixedPolicy: _omitted, ...bare } = FIXED_BASELINE;
  const config = deriveRepositoryInspectionConfig(
    bare,
    envelopeWith(WITH_SCRIPT),
  );
  const policy = config.fixedPolicy!;
  assertEquals(policy.commands, [{
    id: DETECTED_UNIT_CHECK_ID,
    argv: ["pnpm", "test:unit"],
  }]);
  assertEquals(policy.decisions, [{
    commandId: DETECTED_UNIT_CHECK_ID,
    mode: "require",
  }]);
  assertEquals(policy.trustedChecker.kind, "repository-inspection");
  await enforceWorkerFixedPolicy(
    await admission(config, [DETECTED_UNIT_CHECK_ID]),
  );
  const none = deriveRepositoryInspectionConfig(
    bare,
    envelopeWith({ scripts: { lint: "x" } }),
  );
  assertEquals(none.fixedPolicy, undefined);
});

test("the derived policy carries the detected unit check as a required, pinned command", async () => {
  const config = deriveRepositoryInspectionConfig(
    FIXED_BASELINE,
    envelopeWith(WITH_SCRIPT),
  );
  const policy = config.fixedPolicy!;
  assertEquals(policy.commands.map((command) => command.id), [
    "lint",
    DETECTED_UNIT_CHECK_ID,
  ]);
  assertEquals(
    policy.commands.find((command) => command.id === DETECTED_UNIT_CHECK_ID)
      ?.argv,
    ["pnpm", "test:unit"],
  );
  assertEquals(
    policy.decisions.find((decision) =>
      decision.commandId === DETECTED_UNIT_CHECK_ID
    )?.mode,
    "require",
  );
  assertEquals(policy.trustedChecker.kind, "repository-inspection");
  await enforceWorkerFixedPolicy(
    await admission(config, ["lint", DETECTED_UNIT_CHECK_ID]),
  );
  await assertRejects(
    async () =>
      await enforceWorkerFixedPolicy(await admission(config, ["lint"])),
    NativeExecutorError,
    "FIXED_REPOSITORY_POLICY_REJECTED",
  );
  assertEquals(FIXED_BASELINE.fixedPolicy.commands.length, 1);
  const without = deriveRepositoryInspectionConfig(
    FIXED_BASELINE,
    envelopeWith({ scripts: { lint: "x" } }),
  );
  assertEquals(without.fixedPolicy!.commands.map((command) => command.id), [
    "lint",
  ]);
});

test("a changed guard test is selected by the detected unit command's lane", async () => {
  const lane = await changedTestLane(
    DETECTED_UNIT_CHECK_ID,
    ["pnpm", "test:unit"],
    REPOSITORY_ROOT,
  );
  assert(lane !== undefined, "the unit command must own a test lane");
  assert(lane.owns(GUARD_TEST), "the lane must own the guard test");
  assertEquals(selectChangedTests([GUARD_TEST, TEMPLATE_SOURCE], lane).run, [
    GUARD_TEST,
  ]);
});

test("the verifier's evidence input carries the passing unit check", () => {
  const evidence: VerificationEvidence = {
    revision: "a".repeat(40),
    candidateHeadSha: "a".repeat(40),
    checksBlocked: false,
    checks: [{
      checkId: DETECTED_UNIT_CHECK_ID,
      command: "pnpm test:unit",
      mode: "require",
      status: "passed",
      reason: "passed",
      exitCode: 0,
      blocking: false,
    }],
    review: null,
  };
  assertEquals(
    verificationEvidenceGaps(evidence).filter((gap) =>
      gap.includes(DETECTED_UNIT_CHECK_ID)
    ),
    [],
  );
  assertEquals(evidenceInputOf(evidence).checks, [{
    checkId: DETECTED_UNIT_CHECK_ID,
    command: "pnpm test:unit",
    exitCode: 0,
    result: "passed",
  }]);
  assert(
    verificationEvidencePrompt(evidence, ["Read"]).includes(
      "- unit (require): passed, reason passed, exit code 0",
    ),
  );
});

const PIN_TEST = "tests/unit/template-pin_test.mjs";

const PIN_TEMPLATE = "templates/deliver.md";

const TEMPLATE_TEXT = "Follow every instruction in it.\n";

function pinTestSource(digest: string): string {
  return [
    'import { createHash } from "node:crypto";',
    'import { readFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    `test("the deliver template matches its pinned digest", () => {`,
    `  const text = readFileSync("${PIN_TEMPLATE}", "utf8");`,
    `  assert.equal(createHash("sha256").update(text).digest("hex"), "${digest}");`,
    "});",
    "",
  ].join("\n");
}

async function pinnedRepository(editTemplate: boolean) {
  const scratch = await prepareScratchRepository("bakery-detected-unit-");
  const digest = createHash("sha256").update(TEMPLATE_TEXT).digest("hex");
  await mkdir(join(scratch.dir, "templates"), { recursive: true });
  await mkdir(join(scratch.dir, "tests/unit"), { recursive: true });
  await writeFile(
    join(scratch.dir, "package.json"),
    JSON.stringify({
      name: "detected-unit-fixture",
      private: true,
      scripts: { "test:unit": "node --test" },
    }),
  );
  await writeFile(
    join(scratch.dir, PIN_TEMPLATE),
    editTemplate ? TEMPLATE_TEXT.replace("every", "each") : TEMPLATE_TEXT,
  );
  await writeFile(join(scratch.dir, PIN_TEST), pinTestSource(digest));
  await gitText(scratch.dir, ["add", "-A"]);
  await gitText(scratch.dir, ["commit", "-m", "candidate"]);
  return {
    dir: scratch.dir,
    baseSha: scratch.baseSha,
    revision: await gitText(scratch.dir, ["rev-parse", "HEAD"]),
    markers: await makeTempDir({ prefix: "bakery-detected-unit-markers-" }),
  };
}

async function detectedFrom(dir: string) {
  const manifest = JSON.parse(
    await readFile(join(dir, "package.json"), "utf8"),
  );
  const detected = detectUnitTestCommand(
    [{ id: "install", argv: ["pnpm", "install"] }],
    manifest,
  );
  assert(detected !== undefined, "the package.json must yield a unit check");
  return detected;
}

test(
  "a template edited without its pinned digest makes the detected unit check fail and name the test",
  { timeout: 120_000 },
  async () => {
    const scratch = await pinnedRepository(true);
    const detected = await detectedFrom(scratch.dir);
    const run = await runCheckExecutor({
      scratch,
      commands: [{ id: detected.id, argv: [...detected.argv, PIN_TEST] }],
      commandTimeLimitMs: 90_000,
    });
    try {
      const result = completedResult(run.outcome);
      assertEquals(result.allRequired, false);
      assertEquals(result.failedCheckIds.length, 1);
      const evidence = evidenceOf(run.publications, detected.id);
      assertEquals(evidence.result, "failed");
      const output = `${evidence.stdout}\n${evidence.stderr}`;
      assert(output.includes(PIN_TEST), "the evidence must name the test file");
      assert(
        output.includes("the deliver template matches its pinned digest"),
        "the evidence must name the failing test",
      );
    } finally {
      await disposeRun(run);
    }
  },
);

test(
  "the same repository without the template edit passes the detected unit check",
  {
    timeout: 120_000,
  },
  async () => {
    const scratch = await pinnedRepository(false);
    const detected = await detectedFrom(scratch.dir);
    const run = await runCheckExecutor({
      scratch,
      commands: [{ id: detected.id, argv: [...detected.argv, PIN_TEST] }],
      commandTimeLimitMs: 90_000,
    });
    try {
      const result = completedResult(run.outcome);
      assertEquals(result.allRequired, true);
      assertEquals(evidenceOf(run.publications, detected.id).result, "passed");
    } finally {
      await disposeRun(run);
    }
  },
);
