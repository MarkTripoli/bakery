import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  BROWSER_STACK_LOCK_DIRECTORY,
  type BrowserProcess,
  type BrowserSpecRun,
  type BrowserSpecRunner,
  browserSpecArgv,
  createBrowserSpecRunner,
  failingBrowserSpecs,
  selectChangedBrowserSpecs,
} from "../../apps/worker/src/check-browser-specs.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const PLAYWRIGHT_FAILURE = [
  "Running 3 tests using 2 workers",
  "  1) [desktop] › tests/tasks.spec.ts:14:3 › tasks page lists runs ───",
  "  2) [phone] › tests/tasks.spec.ts:14:3 › tasks page lists runs ───",
  "  3) tests/nested/menu.spec.ts:8:1 › menu opens ───",
  "  3 failed",
].join("\n");

type Call = { readonly argv: readonly string[]; readonly project?: string };

async function scratchState(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "bakery-browser-specs-"));
}

function scriptedProcess(
  stateDir: string,
  calls: Call[],
  specs: { code: number | null; output: string },
  up: { code: number | null } = { code: 0 },
): BrowserProcess {
  return async (argv, options) => {
    calls.push({ argv, project: options.environment.BAKERY_STACK_PROJECT });
    if (argv[2] === "up") {
      const envFile = join(stateDir, "stack.env");
      await writeFile(
        envFile,
        "BAKERY_WEB_PORT=4100\nBAKERY_SERVER_PORT=4200\n",
      );
      return { code: up.code, output: `ready\n${envFile}\n` };
    }
    if (argv[2] === "down") return { code: 0, output: "" };
    assertEquals(options.environment.BAKERY_REAL_API, "1");
    assertEquals(options.environment.BAKERY_WEB_PORT, "4100");
    return specs;
  };
}

function request(worktree: string, signal = new AbortController().signal) {
  return {
    worktree,
    specs: ["apps/web/tests/tasks.spec.ts"],
    environment: { HOME: worktree },
    deadlineMs: 60_000,
    signal,
  };
}

async function lockExists(stateDir: string): Promise<boolean> {
  return await stat(join(stateDir, BROWSER_STACK_LOCK_DIRECTORY)).then(
    () => true,
    () => false,
  );
}

test("only safe changed Playwright specs under apps/web/tests are picked", () => {
  assertEquals(
    selectChangedBrowserSpecs([
      "apps/web/tests/b.spec.ts",
      "apps/web/tests/a.spec.ts",
      "apps/web/tests/a.spec.ts",
      "apps/web/src/pages/Tasks.tsx",
      "tests/unit/a_test.ts",
      "apps/web/tests/../x.spec.ts",
      "apps/web/tests/helpers/x.ts",
    ]),
    ["apps/web/tests/a.spec.ts", "apps/web/tests/b.spec.ts"],
  );
});

test("the browser argv runs only the given specs with two workers", () => {
  assertEquals(browserSpecArgv(["apps/web/tests/a.spec.ts"]), [
    "pnpm",
    "--dir",
    "apps/web",
    "exec",
    "playwright",
    "test",
    "tests/a.spec.ts",
    "--workers=2",
    "--reporter=line",
  ]);
});

test("failing specs are read from the Playwright line reporter once each", () => {
  assertEquals(failingBrowserSpecs(PLAYWRIGHT_FAILURE), [
    "apps/web/tests/nested/menu.spec.ts",
    "apps/web/tests/tasks.spec.ts",
  ]);
});

test("a failing spec fails the run, names the spec and still tears the stack down", async () => {
  const stateDir = await scratchState();
  try {
    const calls: Call[] = [];
    const runner = createBrowserSpecRunner({
      stateDir,
      process: scriptedProcess(stateDir, calls, {
        code: 1,
        output: PLAYWRIGHT_FAILURE,
      }),
      projectName: () => "bakery-check-one",
    });
    const run = await runner.run(request(stateDir));
    assertEquals(run.outcome, "failed");
    assertEquals(run.exitCode, 1);
    assert(
      run.report.includes("failing browser spec: apps/web/tests/tasks.spec.ts"),
    );
    assertEquals(calls.map((call) => call.argv[2] ?? call.argv[0]), [
      "up",
      "apps/web",
      "down",
    ]);
    assertEquals(calls[0]!.project, "bakery-check-one");
    assertEquals(calls[2]!.project, "bakery-check-one");
    assertEquals(await lockExists(stateDir), false);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a stack that does not start is reported, torn down and not a failure", async () => {
  const stateDir = await scratchState();
  try {
    const calls: Call[] = [];
    const runner = createBrowserSpecRunner({
      stateDir,
      process: scriptedProcess(stateDir, calls, { code: 0, output: "" }, {
        code: 1,
      }),
    });
    const run = await runner.run(request(stateDir));
    assertEquals(run.outcome, "stack_unavailable");
    assert(run.report.includes("the stack did not start (exit 1)"));
    assertEquals(calls.map((call) => call.argv[2]), ["up", "down"]);
    assertEquals(await lockExists(stateDir), false);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a second run on the machine waits until the first stack is down", async () => {
  const stateDir = await scratchState();
  try {
    const events: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const process: BrowserProcess = async (argv, options) => {
      const project = options.environment.BAKERY_STACK_PROJECT;
      if (argv[2] === "up") {
        events.push(`${project} up`);
        const envFile = join(stateDir, `${project}.env`);
        await writeFile(envFile, "BAKERY_WEB_PORT=4100\n");
        return { code: 0, output: `${envFile}\n` };
      }
      if (argv[2] === "down") {
        events.push(`${project} down`);
        return { code: 0, output: "" };
      }
      if (first) {
        first = false;
        await held;
      }
      return { code: 0, output: "1 passed" };
    };
    let next = 0;
    const runner = createBrowserSpecRunner({
      stateDir,
      process,
      projectName: () => `p${++next}`,
      limits: { lockPollMs: 5 },
    });
    const one = runner.run(request(stateDir));
    while (!events.includes("p1 up")) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const two = runner.run(request(stateDir));
    await new Promise((r) => setTimeout(r, 50));
    assertEquals(events, ["p1 up"]);
    release();
    const runs: BrowserSpecRun[] = await Promise.all([one, two]);
    assertEquals(runs.map((run) => run.outcome), ["passed", "passed"]);
    assertEquals(events, ["p1 up", "p1 down", "p2 up", "p2 down"]);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a lock left by a dead worker is taken over", async () => {
  const stateDir = await scratchState();
  try {
    const lock = join(stateDir, BROWSER_STACK_LOCK_DIRECTORY);
    await mkdir(lock);
    await writeFile(join(lock, "owner"), "999999");
    const calls: Call[] = [];
    const runner = createBrowserSpecRunner({
      stateDir,
      process: scriptedProcess(stateDir, calls, {
        code: 0,
        output: "1 passed",
      }),
      isAlive: () => false,
      limits: { lockWaitMs: 50, lockPollMs: 5 },
    });
    const run = await runner.run(request(stateDir));
    assertEquals(run.outcome, "passed");
    assertEquals(await lockExists(stateDir), false);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

const SUITE = [...sh('echo "suite ran"'), "tests/unit/"];

function fakeRunner(
  result: BrowserSpecRun,
  seen: string[][],
): BrowserSpecRunner {
  return {
    run: (request) => {
      seen.push([...request.specs]);
      return Promise.resolve(result);
    },
  };
}

test("a check whose change adds a failing browser spec fails and names it", async () => {
  const scratch = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
    "tests/unit/a_test.ts": "PASS\n",
  });
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "failed",
      exitCode: 1,
      failing: ["apps/web/tests/tasks.spec.ts"],
      report: "[bakery] failing browser spec: apps/web/tests/tasks.spec.ts\n",
      durationMs: 5,
    }, seen),
  });
  try {
    assertEquals(seen, [["apps/web/tests/tasks.spec.ts"]]);
    const result = completedResult(run.outcome);
    assertEquals(result.failedCheckIds.length, 1);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assertEquals(evidence.exitCode, 1);
    assert(evidence.stdout.includes("suite ran"));
    assert(
      evidence.stdout.includes(
        "failing browser spec: apps/web/tests/tasks.spec.ts",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("a worker without a browser stack says the changed specs did not run", async () => {
  const scratch = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: SUITE }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("1 changed browser spec not run"));
  } finally {
    await disposeRun(run);
  }
});

test("a change with no browser spec never starts a stack", async () => {
  const scratch = await committedScratch({ "src/code.ts": "x\n" });
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "passed",
      exitCode: 0,
      failing: [],
      report: "",
      durationMs: 0,
    }, seen),
  });
  try {
    assertEquals(seen, []);
    assertEquals(completedResult(run.outcome).allRequired, true);
  } finally {
    await disposeRun(run);
  }
});
