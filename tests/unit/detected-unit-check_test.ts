import { cp, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  DETECTED_UNIT_CHECK_ID,
  detectUnitTestCommand,
} from "../../apps/server/src/modules/projects/repository-inspect.ts";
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

const WITH_SCRIPT = { scripts: { "test:unit": "node scripts/run-tests.ts unit" } };

test("a package.json with a test:unit script gives a detected unit check", () => {
  assertEquals(detectUnitTestCommand([{ id: "lint", argv: ["pnpm", "lint"] }], WITH_SCRIPT), {
    id: DETECTED_UNIT_CHECK_ID,
    argv: ["pnpm", "test:unit"],
  });
});

test("no test:unit script, no package.json or a malformed scripts field gives no detected check", () => {
  const commands = [{ id: "lint", argv: ["pnpm", "lint"] }];
  assertEquals(detectUnitTestCommand(commands, { scripts: { lint: "x" } }), undefined);
  assertEquals(detectUnitTestCommand(commands, {}), undefined);
  assertEquals(detectUnitTestCommand(commands, null), undefined);
  assertEquals(detectUnitTestCommand(commands, undefined), undefined);
  assertEquals(detectUnitTestCommand(commands, { scripts: ["test:unit"] }), undefined);
  assertEquals(detectUnitTestCommand(commands, { scripts: { "test:unit": 1 } }), undefined);
});

test("a policy command that already runs test:unit, or already holds the id, gives no duplicate", () => {
  assertEquals(
    detectUnitTestCommand([{ id: "tests", argv: ["pnpm", "test:unit"] }], WITH_SCRIPT),
    undefined,
  );
  assertEquals(
    detectUnitTestCommand([{ id: DETECTED_UNIT_CHECK_ID, argv: ["true"] }], WITH_SCRIPT),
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

async function linkInstalledModules(copy: string): Promise<string[]> {
  const linked: string[] = [];
  const holders = [".", ...(await Promise.all(["apps", "packages"].map(async (group) => {
    const names = existsSync(join(REPOSITORY_ROOT, group))
      ? await readdir(join(REPOSITORY_ROOT, group))
      : [];
    return names.map((name) => `${group}/${name}`);
  }))).flat()];
  for (const holder of holders) {
    const source = join(REPOSITORY_ROOT, holder, "node_modules");
    if (!existsSync(source)) continue;
    await mkdir(join(copy, holder), { recursive: true });
    await symlink(source, join(copy, holder, "node_modules"));
    linked.push(holder === "." ? "node_modules" : `${holder}/node_modules`);
  }
  return linked;
}

async function repositoryCopy(edit: boolean) {
  const scratch = await prepareScratchRepository("bakery-detected-unit-");
  const excluded = new Set(["node_modules", ".git", "docs", ".bakery", "dist"]);
  await cp(REPOSITORY_ROOT, scratch.dir, {
    recursive: true,
    filter: (source) => {
      const name = source.split("/").pop()!;
      return !excluded.has(name);
    },
  });
  if (edit) {
    const path = join(scratch.dir, TEMPLATE_SOURCE);
    const original = await readFile(path, "utf8");
    const edited = original.replace(
      "Follow every instruction in it",
      "Follow each instruction in it",
    );
    assert(edited !== original, "the template edit must change the file");
    await writeFile(path, edited);
  }
  const linked = await linkInstalledModules(scratch.dir);
  await gitText(scratch.dir, ["add", "-A"]);
  for (const path of linked) await gitText(scratch.dir, ["add", "-f", path]);
  await gitText(scratch.dir, ["commit", "-m", "candidate", "--allow-empty"]);
  return {
    dir: scratch.dir,
    baseSha: scratch.baseSha,
    revision: await gitText(scratch.dir, ["rev-parse", "HEAD"]),
    markers: await makeTempDir({ prefix: "bakery-detected-unit-markers-" }),
  };
}

async function detectedFrom(dir: string) {
  const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  const detected = detectUnitTestCommand(
    [{ id: "install", argv: ["pnpm", "install"] }],
    manifest,
  );
  assert(detected !== undefined, "the copy's package.json must yield a unit check");
  return detected;
}

test("a Deliver template edited without its pinned digest makes the detected unit check fail and name the guard test", { timeout: 600_000 }, async () => {
  const scratch = await repositoryCopy(true);
  const detected = await detectedFrom(scratch.dir);
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: detected.id, argv: [...detected.argv, GUARD_TEST] }],
    commandTimeLimitMs: 540_000,
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, false);
    assertEquals(result.failedCheckIds.length, 1);
    const evidence = evidenceOf(run.publications, detected.id);
    assertEquals(evidence.result, "failed");
    assert(
      `${evidence.stdout}\n${evidence.stderr}`.includes(GUARD_TEST),
      "the evidence must name the failing test file",
    );
  } finally {
    await disposeRun(run);
  }
});

test("the same copy without the template edit passes the detected unit check", { timeout: 600_000 }, async () => {
  const scratch = await repositoryCopy(false);
  const detected = await detectedFrom(scratch.dir);
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: detected.id, argv: [...detected.argv, GUARD_TEST] }],
    commandTimeLimitMs: 540_000,
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, true);
    assertEquals(evidenceOf(run.publications, detected.id).result, "passed");
  } finally {
    await disposeRun(run);
  }
});
