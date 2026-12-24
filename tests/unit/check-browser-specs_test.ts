import { mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  BROWSER_SPEC_FILE_LIMIT,
  type BrowserLaunch,
  type BrowserProcess,
  type BrowserProcessResult,
  type BrowserSpecRun,
  type BrowserSpecRunner,
  browserSpecArgv,
  browserStackEnvFile,
  createBrowserSpecRunner,
  browserSpecVerdicts,
  failingBrowserSpecs,
  selectBrowserSpecs,
  selectChangedBrowserSpecs,
} from "../../apps/worker/src/check-browser-specs.ts";
import {
  checkLaunch,
  dockerSocketPaths,
} from "../../apps/worker/src/check-network.ts";
import { tryLockExclusive } from "../../apps/worker/src/os-file-lock.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  faultCode,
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
const STACK_ROOT = "/pinned/bakery";
const SANDBOX = "/boundary/egress.sh";

type Call = {
  readonly step: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string>>;
};

type Script = {
  readonly orphans?: string;
  readonly reapCode?: number;
  readonly up?: number;
  readonly upTimedOut?: boolean;
  readonly specs?: Partial<BrowserProcessResult>;
  readonly down?: number;
  readonly forcedDown?: number;
  readonly holdSpecs?: Promise<void>;
  readonly stills?: readonly string[];
  readonly specsThrow?: boolean;
};

function stepOf(argv: readonly string[]): string {
  if (argv[0] === SANDBOX) return "specs";
  if (argv[0] === "docker" && argv[1] === "ps") return "list";
  if (argv[0] === "docker") return `compose-down ${argv[3]}`;
  return argv[2]!;
}

function scriptedProcess(
  stateDir: string,
  calls: Call[],
  script: Script = {},
): BrowserProcess {
  return async (argv, options) => {
    const step = stepOf(argv);
    calls.push({
      step,
      argv,
      cwd: options.cwd,
      environment: options.environment,
    });
    const done = (code: number | null, output = ""): BrowserProcessResult => ({
      code,
      output,
      timedOut: false,
    });
    if (step === "list") {
      return done(script.reapCode ?? 0, script.orphans ?? "");
    }
    if (step.startsWith("compose-down ")) {
      return done(
        step.endsWith(options.environment.BAKERY_STACK_PROJECT!)
          ? script.forcedDown ?? 0
          : script.reapCode ?? 0,
      );
    }
    if (step === "up") {
      await writeFile(
        browserStackEnvFile(
          stateDir,
          options.environment.BAKERY_STACK_PROJECT!,
        ),
        "BAKERY_WEB_PORT=4100\nBAKERY_SERVER_PORT=4200\nBAKERY_POSTGRES_PORT=4300\nDOCKER_HOST=unix:///leak.sock\n",
      );
      return {
        code: script.up ?? 0,
        output: "ready\n/candidate/chosen.env\n",
        timedOut: script.upTimedOut ?? false,
      };
    }
    if (step === "down") return done(script.down ?? 0);
    await script.holdSpecs;
    if (script.specsThrow === true) throw new Error("spawn exploded");
    const stillsDir = options.environment.BAKERY_STILLS_DIR;
    if (stillsDir !== undefined) {
      for (const file of script.stills ?? []) {
        await writeFile(join(stillsDir, file), `png ${file}`);
      }
    }
    return {
      code: 0,
      output: "1 passed",
      timedOut: false,
      ...script.specs,
    };
  };
}

const sandboxLaunch: BrowserLaunch = (argv, _environment, ports) => ({
  executable: SANDBOX,
  args: [ports.join(","), ...argv],
});

function request(
  worktree: string,
  overrides: Partial<Parameters<BrowserSpecRunner["run"]>[0]> = {},
) {
  return {
    worktree,
    specs: ["apps/web/tests/tasks.spec.ts"],
    environment: { HOME: worktree, DOCKER_HOST: "unix:///host.sock" },
    launch: sandboxLaunch,
    deadlineMs: 60_000,
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function scratch(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "bakery-browser-specs-"));
}

function runner(stateDir: string, calls: Call[], script: Script = {}, extra: {
  lockPath?: string;
  projectName?: () => string;
  limits?: { lockWaitMs?: number; lockPollMs?: number };
} = {}): BrowserSpecRunner {
  return createBrowserSpecRunner({
    stateDir,
    lockPath: extra.lockPath ?? join(stateDir, "machine.lock"),
    stackRoot: STACK_ROOT,
    stackEnvironment: { PATH: "/usr/bin", DOCKER_HOST: "unix:///worker.sock" },
    process: scriptedProcess(stateDir, calls, script),
    projectName: extra.projectName ?? (() => "bakery-check-one"),
    limits: { lockPollMs: 5, ...extra.limits },
  });
}

async function lockIsFree(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    return await tryLockExclusive(handle);
  } finally {
    await handle.close();
  }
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
    {
      run: ["apps/web/tests/a.spec.ts", "apps/web/tests/b.spec.ts"],
      skipped: 0,
    },
  );
});

test("specs past the limit are counted as skipped", () => {
  const many = Array.from(
    { length: BROWSER_SPEC_FILE_LIMIT + 3 },
    (_, index) => `apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`,
  );
  const selection = selectChangedBrowserSpecs(many);
  assertEquals(selection.run.length, BROWSER_SPEC_FILE_LIMIT);
  assertEquals(selection.skipped, 3);
});

const TASKS_PAGE = "apps/web/src/pages/Tasks.tsx";
const TASKS_SPEC = "apps/web/tests/tasks.spec.ts";

test("a changed web file selects the spec that names it, once", () => {
  const sources = [
    { path: TASKS_SPEC, text: `visits ${TASKS_PAGE}` },
    { path: "apps/web/tests/menu.spec.ts", text: "opens the menu" },
  ];
  const expected = { run: [TASKS_SPEC], skipped: 0 };
  assertEquals(selectBrowserSpecs([TASKS_PAGE], sources), expected);
  assertEquals(selectBrowserSpecs([TASKS_PAGE, TASKS_SPEC], sources), expected);
  assertEquals(
    browserSpecArgv(selectBrowserSpecs([TASKS_PAGE], sources).run).includes(
      "--workers=2",
    ),
    true,
  );
});

test("a change outside apps/web selects no covering spec", () => {
  const sources = [{ path: TASKS_SPEC, text: "apps/server/src/routes.ts" }];
  assertEquals(selectBrowserSpecs(["apps/server/src/routes.ts"], sources), {
    run: [],
    skipped: 0,
  });
});

test("covering specs past the limit are counted as skipped", () => {
  const sources = Array.from(
    { length: BROWSER_SPEC_FILE_LIMIT + 2 },
    (_, index) => ({
      path: `apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`,
      text: TASKS_PAGE,
    }),
  );
  const selection = selectBrowserSpecs([TASKS_PAGE], sources);
  assertEquals(selection.run.length, BROWSER_SPEC_FILE_LIMIT);
  assertEquals(selection.skipped, 2);
});

test("a failing covering spec fails the run and is named", () => {
  const verdicts = browserSpecVerdicts(
    [TASKS_PAGE, TASKS_SPEC],
    {
      outcome: "failed",
      exitCode: 1,
      timedOut: false,
      failing: [TASKS_SPEC],
      report: "",
      durationMs: 0,
    },
    true,
  );
  assertEquals(verdicts, [{ spec: TASKS_SPEC, status: "failed" }]);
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

test("a loopback launch allows only the stack ports and hides the Docker sockets", () => {
  const launched = checkLaunch({
    egressLauncher: "/b/egress.sh",
    launcher: "/b/launch.sh",
    node: "/n/node",
    relayScript: "/b/relay.ts",
    hosts: ["registry.npmjs.org"],
    relaySocket: "/r/s",
    loopbackPorts: [4200, 4300],
    hidden: dockerSocketPaths({
      DOCKER_HOST: "unix:///srv/docker.sock",
      XDG_RUNTIME_DIR: "/run/user/7",
    }),
    readable: [],
    writable: [],
    cwd: "/w",
    environmentNames: [],
    argv: ["/bin/true"],
  });
  assertEquals(launched.executable, "/b/egress.sh");
  const args = [...launched.args];
  assertEquals(
    args[args.indexOf("--allow") + 1],
    "127.0.0.1:4200,127.0.0.1:4300",
  );
  assert(!args.includes("--relay-socket"));
  for (
    const socket of [
      "/run/docker.sock",
      "/var/run/docker.sock",
      "/srv/docker.sock",
      "/run/user/7/docker.sock",
    ]
  ) assert(args.includes(socket), socket);
});

test("a failing spec fails the run, names the spec and runs only inside the boundary", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, {
      specs: { code: 1, output: PLAYWRIGHT_FAILURE },
    }).run(request(stateDir));
    assertEquals(run.outcome, "failed");
    assertEquals(run.exitCode, 1);
    assert(
      run.report.includes("failing browser spec: apps/web/tests/tasks.spec.ts"),
    );
    assertEquals(calls.map((call) => call.step), [
      "list",
      "up",
      "specs",
      "down",
    ]);
    const up = calls[1]!;
    assertEquals(up.cwd, STACK_ROOT);
    assertEquals(up.argv[1], `${STACK_ROOT}/scripts/dev-stack.sh`);
    assertEquals(up.environment.BAKERY_STACK_PROJECT, "bakery-check-one");
    assertEquals(up.environment.DOCKER_HOST, "unix:///worker.sock");
    assertEquals(
      up.environment.XDG_RUNTIME_DIR,
      join(stateDir, "browser-stacks"),
    );
    const specs = calls[2]!;
    assertEquals(specs.cwd, stateDir);
    assertEquals(specs.argv[1], "4300,4200");
    assertEquals(specs.environment.BAKERY_REAL_API, "1");
    assertEquals(specs.environment.BAKERY_WEB_PORT, "4100");
    assertEquals(specs.environment.DOCKER_HOST, undefined);
    assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("the machine lock file is shared with the worker's group only", async () => {
  const stateDir = await scratch();
  try {
    await runner(stateDir, []).run(request(stateDir));
    const lock = await stat(join(stateDir, "machine.lock"));
    assertEquals(lock.mode & 0o777, 0o660);
    assertEquals(lock.gid, process.getgid!());
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a change to the server or contracts says the API is the worker's build", async () => {
  const stateDir = await scratch();
  try {
    const touched = await createBrowserSpecRunner({
      stateDir,
      lockPath: join(stateDir, "machine.lock"),
      stackRoot: STACK_ROOT,
      process: scriptedProcess(stateDir, []),
      projectName: () => "bakery-check-one",
      limits: { lockPollMs: 5 },
      buildRevision: "abc1234def",
    }).run(request(stateDir, {
      changedPaths: [
        "apps/web/tests/tasks.spec.ts",
        "packages/contracts/src/check-evidence.ts",
      ],
    }));
    assert(
      touched.report.includes(
        "[bakery] the API is the worker's build at abc1234def; server changes in this PR are not under test.",
      ),
    );
    const untouched = await runner(stateDir, []).run(request(stateDir, {
      changedPaths: ["apps/web/tests/tasks.spec.ts", "apps/serverless/x.ts"],
    }));
    assert(!untouched.report.includes("worker's build"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("the env file comes from the worker's own state, not the stack's output", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls).run(request(stateDir));
    assertEquals(run.outcome, "passed");
    assertEquals(calls[2]!.environment.BAKERY_SERVER_PORT, "4200");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a check with no sandbox boundary never starts a stack", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls).run(
      request(stateDir, { launch: undefined }),
    );
    assertEquals(run.outcome, "stack_unavailable");
    assert(run.report.includes("no sandbox boundary"));
    assertEquals(calls, []);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a stack that does not start is reported, torn down and not a failure", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, { up: 1 }).run(request(stateDir));
    assertEquals(run.outcome, "stack_unavailable");
    assert(run.report.includes("the stack did not start (exit 1)"));
    assertEquals(calls.map((call) => call.step), ["list", "up", "down"]);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a spec run stopped at the deadline is reported as a timeout", async () => {
  const stateDir = await scratch();
  try {
    const run = await runner(stateDir, [], {
      specs: { code: null, output: "", timedOut: true },
    }).run(request(stateDir));
    assertEquals(run.outcome, "failed");
    assertEquals(run.timedOut, true);
    assertEquals(run.exitCode, null);
    assert(run.report.includes("ran past the check deadline"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("old bakery-check stacks are taken down before a new one starts", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, {
      orphans: "bakery-check-old\nbakery-dev-main\nbakery-check-old\n",
    }).run(request(stateDir));
    assertEquals(run.outcome, "passed");
    assertEquals(calls.map((call) => call.step), [
      "list",
      "compose-down bakery-check-old",
      "up",
      "specs",
      "down",
    ]);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("an old stack that will not come down stops the run before up", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, {
      orphans: "bakery-check-old\n",
      reapCode: 1,
    }).run(request(stateDir));
    assertEquals(run.outcome, "stack_unavailable");
    assert(!calls.some((call) => call.step === "up"));
    assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a stack that will not come down is a teardown failure", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, { down: 1, forcedDown: 1 }).run(
      request(stateDir),
    );
    assertEquals(run.outcome, "teardown_failed");
    assertEquals(calls.map((call) => call.step).slice(-2), [
      "down",
      "compose-down bakery-check-one",
    ]);
    assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a failed down that a forced down clears is not a failure", async () => {
  const stateDir = await scratch();
  try {
    const run = await runner(stateDir, [], { down: 1 }).run(request(stateDir));
    assertEquals(run.outcome, "passed");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("two workers with different state share one machine lock", async () => {
  const lockDir = await scratch();
  const first = await scratch();
  const second = await scratch();
  try {
    const lockPath = join(lockDir, "machine.lock");
    const events: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const watch = (name: string, stateDir: string, hold?: Promise<void>) => {
      const calls: Call[] = [];
      const base = scriptedProcess(stateDir, calls, { holdSpecs: hold });
      return createBrowserSpecRunner({
        stateDir,
        lockPath,
        stackRoot: STACK_ROOT,
        stackEnvironment: {},
        process: async (argv, options) => {
          const step = stepOf(argv);
          if (step === "up" || step === "down") events.push(`${name} ${step}`);
          return await base(argv, options);
        },
        projectName: () => `bakery-check-${name}`,
        limits: { lockPollMs: 5 },
      });
    };
    const one = watch("one", first, held).run(request(first));
    while (!events.includes("one up")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const two = watch("two", second).run(request(second));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assertEquals(events, ["one up"]);
    release();
    const runs: BrowserSpecRun[] = await Promise.all([one, two]);
    assertEquals(runs.map((run) => run.outcome), ["passed", "passed"]);
    assertEquals(events, ["one up", "one down", "two up", "two down"]);
  } finally {
    for (const path of [lockDir, first, second]) {
      await rm(path, { recursive: true, force: true });
    }
  }
});

test("waiting for a held machine lock ends at the check deadline", async () => {
  const stateDir = await scratch();
  const lockPath = join(stateDir, "machine.lock");
  await writeFile(lockPath, "");
  const holder = await open(lockPath, "r");
  try {
    assert(await tryLockExclusive(holder));
    const calls: Call[] = [];
    const startedAt = Date.now();
    const run = await runner(stateDir, calls, {}, {
      limits: { lockWaitMs: 60_000 },
    }).run(request(stateDir, { deadlineMs: 400 }));
    assertEquals(run.outcome, "stack_unavailable");
    assert(Date.now() - startedAt < 5_000);
    assertEquals(calls, []);
    await holder.close();
    assertEquals(await lockIsFree(lockPath), true);
  } finally {
    await holder.close().catch(() => undefined);
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a stillsDir is prepared, handed to the specs and its stills are returned", async () => {
  const stateDir = await scratch();
  try {
    const stillsDir = join(stateDir, "stills");
    await mkdir(stillsDir, { recursive: true });
    await writeFile(join(stillsDir, "stale-desktop-light.png"), "old");
    const calls: Call[] = [];
    const head = "b".repeat(40);
    const run = await runner(stateDir, calls, {
      stills: ["page-desktop-light.png", "page-phone-dark.png"],
    }).run(request(stateDir, { stillsDir, headSha: head }));
    assertEquals(run.outcome, "passed");
    assertEquals(calls[2]!.environment.BAKERY_STILLS_DIR, stillsDir);
    assertEquals(
      calls[2]!.environment.BAKERY_STILLS_DESKTOP_VIEWPORT,
      "1440x900",
    );
    assertEquals(calls[2]!.environment.BAKERY_STILLS_PHONE_VIEWPORT, "390x844");
    assertEquals(
      run.stills?.map((still) => still.file),
      ["page-desktop-light.png", "page-phone-dark.png"],
    );
    assert(run.report.includes(`captured 2 stills at ${head}`));
    assert(!run.report.includes("stale-desktop-light.png"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("without a stillsDir the specs get no stills variable and no stills come back", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    const run = await runner(stateDir, calls, {
      stills: ["page-desktop-light.png"],
    }).run(request(stateDir));
    assertEquals(calls[2]!.environment.BAKERY_STILLS_DIR, undefined);
    assertEquals(run.stills, undefined);
    assert(!run.report.includes("stills"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a run that captured no still says so", async () => {
  const stateDir = await scratch();
  try {
    const run = await runner(stateDir, []).run(request(stateDir, {
      stillsDir: join(stateDir, "stills"),
      headSha: "c".repeat(40),
    }));
    assertEquals(run.stills, []);
    assert(run.report.includes("no still was captured"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("the spec exit code is in the run and its report", async () => {
  const stateDir = await scratch();
  try {
    const run = await runner(stateDir, [], {
      specs: { code: 3, output: "boom" },
    }).run(request(stateDir));
    assertEquals(run.exitCode, 3);
    assert(run.report.includes("failed (exit 3)"));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("the stack is taken down and the lock released after success, failure and timeout", async () => {
  for (
    const specs of [
      { code: 0 },
      { code: 1, output: PLAYWRIGHT_FAILURE },
      { code: null, output: "", timedOut: true },
    ]
  ) {
    const stateDir = await scratch();
    try {
      const calls: Call[] = [];
      await runner(stateDir, calls, { specs }).run(request(stateDir));
      assertEquals(calls.map((call) => call.step).slice(-2), ["specs", "down"]);
      assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  }
});

test("an abort during the specs still takes the stack down and frees the lock", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const pending = runner(stateDir, calls, { holdSpecs: held }).run(
      request(stateDir, { signal: controller.signal }),
    );
    while (!calls.some((call) => call.step === "specs")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort();
    release();
    const run = await pending;
    assertEquals(run.outcome, "aborted");
    assertEquals(calls.map((call) => call.step).slice(-2), ["specs", "down"]);
    assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a crash while running the specs still takes the stack down and frees the lock", async () => {
  const stateDir = await scratch();
  try {
    const calls: Call[] = [];
    let thrown = false;
    try {
      await runner(stateDir, calls, { specsThrow: true }).run(
        request(stateDir),
      );
    } catch {
      thrown = true;
    }
    assert(thrown);
    assertEquals(calls.map((call) => call.step).slice(-2), ["specs", "down"]);
    assertEquals(await lockIsFree(join(stateDir, "machine.lock")), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

const SUITE = [...sh('echo "suite ran"'), "tests/unit/"];
const FAILING_SUITE = [...sh('echo "suite ran"; exit 1'), "tests/unit/"];

function fakeRunner(
  result: Omit<BrowserSpecRun, "timedOut"> & { timedOut?: boolean },
  seen: string[][],
): BrowserSpecRunner {
  return {
    run: (request) => {
      seen.push([...request.specs]);
      return Promise.resolve({ timedOut: false, ...result });
    },
  };
}

test("a check whose change adds a failing browser spec fails and names it", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
    "tests/unit/a_test.ts": "PASS\n",
  });
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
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
    assertEquals(evidence.reason, "browser_spec_failed");
    assertEquals(evidence.exitCode, null);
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

test("a browser spec run stopped at the deadline fails as a deadline", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "failed",
      exitCode: null,
      timedOut: true,
      failing: [],
      report: "[bakery] the browser specs ran past the check deadline\n",
      durationMs: 5,
    }, []),
  });
  try {
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assertEquals(evidence.reason, "deadline");
  } finally {
    await disposeRun(run);
  }
});

test("a stack that will not come down stops the check with a fault", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "teardown_failed",
      exitCode: null,
      failing: [],
      report: "[bakery] the stack did not come down\n",
      durationMs: 5,
    }, []),
  });
  try {
    assertEquals(faultCode(run.outcome), "CHECK_BROWSER_STACK_TEARDOWN");
  } finally {
    await disposeRun(run);
  }
});

test("a worker without a browser stack says the changed specs did not run", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("1 changed browser spec not run"));
    assert(
      evidence.stdout.includes(
        "[bakery] changed browser spec operator run: apps/web/tests/tasks.spec.ts",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("a failed test lane says the changed specs did not run", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: FAILING_SUITE }],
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
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assert(
      evidence.stdout.includes(
        "1 changed browser spec not run: the test lane did not pass",
      ),
    );
    assert(
      evidence.stdout.includes(
        "[bakery] changed browser spec not run: apps/web/tests/tasks.spec.ts",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("specs past the limit are named as not run in the check output", async () => {
  const files: Record<string, string> = {};
  for (let index = 0; index < BROWSER_SPEC_FILE_LIMIT + 2; index += 1) {
    files[`apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`] = "x\n";
  }
  const scratchRepo = await committedScratch(files);
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "passed",
      exitCode: 0,
      failing: [],
      report: "[bakery] the changed browser specs passed.\n",
      durationMs: 0,
    }, seen),
  });
  try {
    assertEquals(seen[0]!.length, BROWSER_SPEC_FILE_LIMIT);
    const evidence = evidenceOf(run.publications, "test");
    assert(
      evidence.stdout.includes(
        "2 more changed browser specs not run: a check runs at most 50",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

function recordingRunner(
  requests: Parameters<BrowserSpecRunner["run"]>[0][],
): BrowserSpecRunner {
  return {
    run: (request) => {
      requests.push(request);
      return Promise.resolve({
        outcome: "passed",
        exitCode: 0,
        timedOut: false,
        failing: [],
        report: "[bakery] the changed browser specs passed.\n",
        durationMs: 0,
      });
    },
  };
}

test("a check passes a stills directory only when the change touches visible UI", async () => {
  for (
    const [files, expectStills] of [
      [{
        "apps/web/tests/tasks.spec.ts": "spec\n",
        "apps/web/src/pages/Tasks.tsx": "export {};\n",
      }, true],
      [{ "apps/web/tests/tasks.spec.ts": "spec\n" }, false],
    ] as const
  ) {
    const scratchRepo = await committedScratch({ ...files });
    const requests: Parameters<BrowserSpecRunner["run"]>[0][] = [];
    const run = await runCheckExecutor({
      scratch: scratchRepo,
      commands: [{ id: "test", argv: SUITE }],
      browserSpecs: recordingRunner(requests),
    });
    try {
      assertEquals(requests.length, 1);
      const sent = requests[0]!;
      if (expectStills) {
        assert(sent.stillsDir?.endsWith("artifacts/ui-baseline/stills"));
        assert((sent.headSha ?? "") !== "");
      } else {
        assertEquals(sent.stillsDir, undefined);
      }
    } finally {
      await disposeRun(run);
    }
  }
});

test("a repository that turns stills off gets no stills directory on a UI change", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
    "apps/web/src/pages/Tasks.tsx": "export {};\n",
  });
  const requests: Parameters<BrowserSpecRunner["run"]>[0][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    stills: { enabled: false },
    browserSpecs: recordingRunner(requests),
  });
  try {
    assertEquals(requests.length, 1);
    assertEquals(requests[0]!.stillsDir, undefined);
    assertEquals(requests[0]!.stillsViewports, undefined);
  } finally {
    await disposeRun(run);
  }
});

test("a repository's still viewports reach the browser run", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
    "apps/web/src/pages/Tasks.tsx": "export {};\n",
  });
  const requests: Parameters<BrowserSpecRunner["run"]>[0][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    stills: { enabled: true, desktop: { width: 1920, height: 1080 } },
    browserSpecs: recordingRunner(requests),
  });
  try {
    assertEquals(requests[0]!.stillsViewports, {
      desktop: { width: 1920, height: 1080 },
      phone: { width: 390, height: 844 },
    });
  } finally {
    await disposeRun(run);
  }
});

test("the stills a browser run took are published as PNG artifacts at the head", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
    "apps/web/src/pages/Tasks.tsx": "export {};\n",
  });
  const file = "tasks-desktop-light.png";
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: {
      run: async (request) => {
        await mkdir(request.stillsDir!, { recursive: true });
        await writeFile(join(request.stillsDir!, file), png);
        return {
          outcome: "passed",
          exitCode: 0,
          timedOut: false,
          failing: [],
          report: "",
          durationMs: 0,
          stills: [{
            file,
            name: "tasks",
            viewport: "desktop",
            scheme: "light",
            sha256: "0".repeat(64),
            bytes: png.byteLength,
          }],
        };
      },
    },
  });
  try {
    const stills = run.publications.filter((publication) =>
      publication.request.mediaType === "image/png"
    );
    assertEquals(stills.length, 1);
    const request = stills[0]!.request;
    assertEquals(request.name, file);
    assertEquals(request.artifactType, "other");
    assertEquals(request.subjectHeadSha, scratchRepo.revision);
    assertEquals(Array.from(request.bytes), Array.from(png));
  } finally {
    await disposeRun(run);
  }
});

test("a browser spec exit code with no named spec reaches the check evidence", async () => {
  const scratchRepo = await committedScratch({
    "apps/web/tests/tasks.spec.ts": "spec\n",
  });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fakeRunner({
      outcome: "failed",
      exitCode: 7,
      failing: [],
      report:
        "[bakery] the browser specs failed (exit 7) and Playwright named no spec.\n",
      durationMs: 5,
    }, []),
  });
  try {
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.reason, "browser_spec_failed");
    assert(evidence.stdout.includes("failed (exit 7)"));
  } finally {
    await disposeRun(run);
  }
});

test("a change with no browser spec never starts a stack", async () => {
  const scratchRepo = await committedScratch({ "src/code.ts": "x\n" });
  const seen: string[][] = [];
  const run = await runCheckExecutor({
    scratch: scratchRepo,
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
