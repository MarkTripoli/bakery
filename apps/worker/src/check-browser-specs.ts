import { spawn } from "node:child_process";
import {
  chmod,
  type FileHandle,
  mkdir,
  open,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AffectedTestSource,
  readLaneTests,
  selectAffectedTests,
} from "./check-affected-tests.ts";
import type { ChangedTestLane } from "./check-changed-tests.ts";
import type { CheckLaunch } from "./check-network.ts";
import { tryLockExclusive } from "./os-file-lock.ts";
import {
  collectStills,
  prepareStillsDirectory,
  type StillFile,
  STILL_VIEWPORTS,
  type StillViewports,
  stillsEnvironment,
  stillsReport,
} from "./browser-stills.ts";

export const BROWSER_STACK_ENVIRONMENT_NAME = "BAKERY_WORKER_BROWSER_STACK";
export const BROWSER_STACK_LOCK_PATH = "/var/tmp/bakery-browser-stack.lock";
export const BROWSER_STACK_STATE_DIRECTORY = "browser-stacks";
export const BROWSER_STACK_PROJECT_PREFIX = "bakery-check-";
export const BROWSER_SPEC_WORKERS = 2;
export const BROWSER_SPEC_FILE_LIMIT = 50;

const PINNED_STACK_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEB_DIRECTORY = "apps/web/";
const BROWSER_SPEC =
  /^apps\/web\/tests\/[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*\.spec\.ts$/;
const FAILING_SPEC_LINE =
  /^\s*\d+\) (?:\[[^\]]+\] › )?(tests\/[A-Za-z0-9._@+/-]+\.spec\.ts):\d+:\d+ › /gm;
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;
const ORPHAN_PROJECT = /^bakery-check-[a-z0-9-]+$/;
const STACK_PORT_NAMES = Object.freeze([
  "BAKERY_POSTGRES_PORT",
  "BAKERY_INNGEST_PORT",
  "BAKERY_SERVER_PORT",
]);
const OUTPUT_TAIL_CHARACTERS = 64 * 1024;
const PRIVATE_DIRECTORY_MODE = 0o700;
const SHARED_LOCK_FILE_MODE = 0o660;
const WORKER_BUILD_PATHS = /^(?:apps\/server|packages\/contracts)\//;

export const BROWSER_STACK_LIMITS = Object.freeze({
  upMs: 5 * 60 * 1000,
  downMs: 2 * 60 * 1000,
  lockWaitMs: 30 * 60 * 1000,
  lockPollMs: 2_000,
});
export type BrowserStackLimits = {
  -readonly [K in keyof typeof BROWSER_STACK_LIMITS]: number;
};

export type BrowserProcessResult = {
  readonly code: number | null;
  readonly output: string;
  readonly timedOut: boolean;
};

export type BrowserProcess = (
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly environment: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
  },
) => Promise<BrowserProcessResult>;

export type BrowserLaunch = (
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
  loopbackPorts: readonly number[],
) => CheckLaunch;

export type BrowserSpecRun = {
  readonly outcome:
    | "passed"
    | "failed"
    | "stack_unavailable"
    | "teardown_failed"
    | "aborted";
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly failing: readonly string[];
  readonly report: string;
  readonly durationMs: number;
  readonly stills?: readonly StillFile[];
};

export type BrowserSpecRequest = {
  readonly stillsDir?: string;
  readonly stillsViewports?: StillViewports;
  readonly headSha?: string;
  readonly worktree: string;
  readonly specs: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly launch: BrowserLaunch | undefined;
  readonly deadlineMs: number;
  readonly signal: AbortSignal;
  readonly changedPaths?: readonly string[];
};

export type BrowserSpecRunner = {
  readonly run: (request: BrowserSpecRequest) => Promise<BrowserSpecRun>;
};

export type BrowserSpecRunnerOptions = {
  readonly stateDir: string;
  readonly lockPath?: string;
  readonly stackRoot?: string;
  readonly stackEnvironment?: Readonly<Record<string, string>>;
  readonly process?: BrowserProcess;
  readonly limits?: Partial<BrowserStackLimits>;
  readonly projectName?: () => string;
  readonly buildRevision?: string;
};

export type BrowserSpecSelection = {
  readonly run: readonly string[];
  readonly skipped: number;
};

export type BrowserSpecStatus =
  | "passed"
  | "failed"
  | "not run"
  | "operator run";

export type BrowserSpecVerdict = {
  readonly spec: string;
  readonly status: BrowserSpecStatus;
};

const SPEC_STATUS_LINE =
  /^\[bakery\] changed browser spec (passed|failed|not run|operator run): (\S+)$/gm;

export function isBrowserSpecPath(path: string): boolean {
  return BROWSER_SPEC.test(path) && !path.split("/").includes("..");
}

export function changedBrowserSpecs(
  paths: readonly string[],
): readonly string[] {
  return [...new Set(paths)].filter(isBrowserSpecPath).sort();
}

export function selectChangedBrowserSpecs(
  paths: readonly string[],
): BrowserSpecSelection {
  const specs = changedBrowserSpecs(paths);
  return {
    run: specs.slice(0, BROWSER_SPEC_FILE_LIMIT),
    skipped: Math.max(0, specs.length - BROWSER_SPEC_FILE_LIMIT),
  };
}

const BROWSER_SPEC_LANE: ChangedTestLane = {
  prefixes: [`${WEB_DIRECTORY}tests/`],
  owns: isBrowserSpecPath,
};

export function selectBrowserSpecs(
  changed: readonly string[],
  sources: readonly AffectedTestSource[],
): BrowserSpecSelection {
  const covering = selectAffectedTests({
    changed: changed.filter((path) => path.startsWith(WEB_DIRECTORY)),
    tests: sources.filter((source) => isBrowserSpecPath(source.path)),
  });
  const coveringFiles = covering.kind === "tests" ? covering.files : [];
  const coveringOverflow = covering.kind === "tests" ? covering.overflow : 0;
  const specs = [
    ...new Set([...changedBrowserSpecs(changed), ...coveringFiles]),
  ].sort();
  return {
    run: specs.slice(0, BROWSER_SPEC_FILE_LIMIT),
    skipped: Math.max(0, specs.length - BROWSER_SPEC_FILE_LIMIT) +
      coveringOverflow,
  };
}

export async function planBrowserSpecs(input: {
  readonly worktree: string;
  readonly changed: readonly string[];
  readonly gitMs: number;
  readonly signal: AbortSignal;
}): Promise<BrowserSpecSelection | "aborted"> {
  const touchesWeb = input.changed.some((path) =>
    path.startsWith(WEB_DIRECTORY)
  );
  if (!touchesWeb) return selectChangedBrowserSpecs(input.changed);
  const sources = await readLaneTests(
    input.worktree,
    BROWSER_SPEC_LANE,
    input.gitMs,
    input.signal,
  );
  if (sources === "aborted") return "aborted";
  return selectBrowserSpecs(
    input.changed,
    sources === "unavailable" ? [] : sources,
  );
}

export function browserSpecArgv(specs: readonly string[]): string[] {
  return [
    "pnpm",
    "--dir",
    "apps/web",
    "exec",
    "playwright",
    "test",
    ...specs.map((spec) => spec.slice(WEB_DIRECTORY.length)),
    `--workers=${BROWSER_SPEC_WORKERS}`,
    "--reporter=line",
  ];
}

export function failingBrowserSpecs(output: string): readonly string[] {
  const found = new Set<string>();
  for (const match of output.matchAll(FAILING_SPEC_LINE)) {
    found.add(`${WEB_DIRECTORY}${match[1]}`);
  }
  return [...found].sort();
}

function statusOfRanSpec(
  spec: string,
  run: BrowserSpecRun | null,
  hasStack: boolean,
): BrowserSpecStatus {
  if (run === null) return hasStack ? "not run" : "operator run";
  if (run.outcome === "passed") return "passed";
  if (run.outcome === "stack_unavailable") return "operator run";
  if (run.outcome !== "failed") return "not run";
  if (run.failing.includes(spec)) return "failed";
  return run.failing.length > 0 && !run.timedOut ? "passed" : "failed";
}

export function browserSpecVerdicts(
  changedPaths: readonly string[],
  run: BrowserSpecRun | null,
  hasStack: boolean,
): readonly BrowserSpecVerdict[] {
  const ran = new Set(selectChangedBrowserSpecs(changedPaths).run);
  return changedBrowserSpecs(changedPaths).map((spec) => ({
    spec,
    status: ran.has(spec)
      ? statusOfRanSpec(spec, run, hasStack)
      : "operator run",
  }));
}

export function browserSpecStatusReport(
  verdicts: readonly BrowserSpecVerdict[],
): string {
  return verdicts.map(({ spec, status }) =>
    `[bakery] changed browser spec ${status}: ${spec}\n`
  ).join("");
}

export function reportedBrowserSpecVerdicts(
  output: string,
): readonly BrowserSpecVerdict[] {
  const latest = new Map<string, BrowserSpecStatus>();
  for (const match of output.matchAll(SPEC_STATUS_LINE)) {
    const spec = match[2]!;
    if (!isBrowserSpecPath(spec)) continue;
    latest.delete(spec);
    latest.set(spec, match[1] as BrowserSpecStatus);
  }
  return [...latest].map(([spec, status]) => ({ spec, status }));
}

export function parseStackEnvironment(text: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = ENV_LINE.exec(line.trim());
    if (match !== null) parsed[match[1]!] = match[2]!;
  }
  return parsed;
}

export function stackLoopbackPorts(
  environment: Readonly<Record<string, string>>,
): readonly number[] {
  return STACK_PORT_NAMES.map((name) => Number(environment[name]))
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535);
}

export function browserStackEnvFile(stateDir: string, project: string): string {
  return join(stateDir, BROWSER_STACK_STATE_DIRECTORY, `${project}.env`);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function browserSpecsNotRunNotice(count: number): string {
  return `\n[bakery] ${
    plural(count, "changed browser spec")
  } not run: this worker has no browser stack (set ${BROWSER_STACK_ENVIRONMENT_NAME}=1 on a machine with Docker, pnpm and Chromium). Marked operator-run.\n`;
}

export function workerBuildApiNotice(
  changedPaths: readonly string[],
  revision: string,
): string {
  return changedPaths.some((path) => WORKER_BUILD_PATHS.test(path))
    ? `[bakery] the API is the worker's build at ${revision}; server changes in this PR are not under test.\n`
    : "";
}

export function browserSpecsLaneFailedNotice(count: number): string {
  return `\n[bakery] ${
    plural(count, "changed browser spec")
  } not run: the test lane did not pass.\n`;
}

export function browserSpecsOverLimitNotice(skipped: number): string {
  return `\n[bakery] ${
    plural(skipped, "more changed browser spec")
  } not run: a check runs at most ${BROWSER_SPEC_FILE_LIMIT}.\n`;
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_CHARACTERS
    ? text.slice(text.length - OUTPUT_TAIL_CHARACTERS)
    : text;
}

function withNewline(text: string): string {
  return text.endsWith("\n") || text === "" ? text : `${text}\n`;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export const spawnBrowserProcess: BrowserProcess = (argv, options) =>
  new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: options.cwd,
      env: options.environment,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk: Buffer) => {
      output = tail(output + chunk.toString("utf8"));
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        return;
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs);
    options.signal.addEventListener("abort", killGroup, { once: true });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", killGroup);
      killGroup();
      resolve({ code, output, timedOut });
    };
    child.on("error", (error) => {
      output = tail(`${output}${error.message}\n`);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });

async function openSharedLockFile(path: string): Promise<FileHandle> {
  try {
    const handle = await open(path, "a", SHARED_LOCK_FILE_MODE);
    await handle.chown(-1, process.getgid?.() ?? -1).catch(() => undefined);
    await chmod(path, SHARED_LOCK_FILE_MODE).catch(() => undefined);
    return handle;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
    return await open(path, "r");
  }
}

async function acquireMachineLock(
  path: string,
  waitMs: number,
  pollMs: number,
  signal: AbortSignal,
): Promise<FileHandle | undefined> {
  const handle = await openSharedLockFile(path);
  const giveUpAt = Date.now() + waitMs;
  try {
    while (!signal.aborted) {
      if (await tryLockExclusive(handle)) return handle;
      const left = giveUpAt - Date.now();
      if (left <= 0) break;
      await delay(Math.min(pollMs, left), signal);
    }
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return undefined;
}

function stackProjectName(): string {
  return `${BROWSER_STACK_PROJECT_PREFIX}${crypto.randomUUID().slice(0, 12)}`;
}

function workerStackEnvironment(): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG"]) {
    const value = process.env[name];
    if (value !== undefined && value !== "") picked[name] = value;
  }
  return picked;
}

function withoutDockerAccess(
  environment: Readonly<Record<string, string>>,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (!name.startsWith("DOCKER_")) kept[name] = value;
  }
  return kept;
}

export function createBrowserSpecRunner(
  options: BrowserSpecRunnerOptions,
): BrowserSpecRunner {
  const limits = { ...BROWSER_STACK_LIMITS, ...options.limits };
  const run = options.process ?? spawnBrowserProcess;
  const lockPath = options.lockPath ?? BROWSER_STACK_LOCK_PATH;
  const stackRoot = options.stackRoot ?? PINNED_STACK_ROOT;
  const stackStateDir = join(options.stateDir, BROWSER_STACK_STATE_DIRECTORY);
  const neverAborted = new AbortController().signal;
  return {
    async run(request) {
      const startedAt = performance.now();
      const elapsed = () =>
        Math.max(0, Math.round(performance.now() - startedAt));
      const downReserve = Math.min(
        limits.downMs,
        Math.floor(request.deadlineMs / 2),
      );
      const budget = () =>
        Math.floor(request.deadlineMs - elapsed() - downReserve);
      const header = `\n[bakery] running ${
        plural(request.specs.length, "changed browser spec")
      } against a per-run stack with ${BROWSER_SPEC_WORKERS} workers:\n${
        request.specs.map((spec) => `  ${spec}\n`).join("")
      }${
        workerBuildApiNotice(
          request.changedPaths ?? [],
          options.buildRevision ?? "an unknown revision",
        )
      }`;
      const result = (
        outcome: BrowserSpecRun["outcome"],
        report: string,
      ): BrowserSpecRun => ({
        outcome,
        exitCode: null,
        timedOut: false,
        failing: [],
        report: `${header}${report}`,
        durationMs: elapsed(),
      });
      const unavailable = (why: string, detail = "") =>
        result(
          "stack_unavailable",
          `${withNewline(detail)}[bakery] browser specs not run: ${why}\n`,
        );
      const cancelled = () =>
        result(
          "aborted",
          "[bakery] browser specs not run: the check was cancelled\n",
        );
      const launch = request.launch;
      if (launch === undefined) {
        return unavailable("this check has no sandbox boundary to run them in");
      }
      if (budget() <= 0) {
        return unavailable("the check deadline left no time for a stack");
      }
      await mkdir(stackStateDir, {
        recursive: true,
        mode: PRIVATE_DIRECTORY_MODE,
      });
      await chmod(stackStateDir, PRIVATE_DIRECTORY_MODE);
      const lock = await acquireMachineLock(
        lockPath,
        Math.min(limits.lockWaitMs, budget()),
        limits.lockPollMs,
        request.signal,
      );
      if (request.signal.aborted) {
        await lock?.close();
        return cancelled();
      }
      if (lock === undefined) {
        return unavailable(
          "another stack held this machine until the check deadline",
        );
      }
      const project = (options.projectName ?? stackProjectName)();
      const stackEnvironment = {
        ...(options.stackEnvironment ?? workerStackEnvironment()),
        BAKERY_STACK_PROJECT: project,
        XDG_RUNTIME_DIR: stackStateDir,
      };
      const runStack = (
        argv: readonly string[],
        timeoutMs: number,
        signal: AbortSignal,
      ) =>
        run(argv, {
          cwd: stackRoot,
          environment: stackEnvironment,
          timeoutMs: Math.max(1, timeoutMs),
          signal,
        });
      const composeDown = (name: string, timeoutMs: number) =>
        runStack(
          [
            "docker",
            "compose",
            "--project-name",
            name,
            "down",
            "-v",
            "--remove-orphans",
          ],
          timeoutMs,
          neverAborted,
        );
      const reapOrphans = async (): Promise<string | undefined> => {
        const listed = await runStack(
          [
            "docker",
            "ps",
            "--all",
            "--filter",
            "label=com.docker.compose.project",
            "--format",
            '{{.Label "com.docker.compose.project"}}',
          ],
          Math.min(limits.downMs, budget()),
          request.signal,
        );
        if (listed.code !== 0) {
          return `listing old stacks failed (exit ${listed.code ?? "none"})`;
        }
        const orphans = [
          ...new Set(listed.output.split("\n").map((line) => line.trim())),
        ].filter((name) => ORPHAN_PROJECT.test(name)).sort();
        for (const orphan of orphans) {
          const down = await composeDown(
            orphan,
            Math.min(limits.downMs, budget()),
          );
          if (down.code !== 0) {
            return `an old stack ${orphan} did not come down (exit ${
              down.code ?? "none"
            })`;
          }
        }
        return undefined;
      };
      const tearDown = async (): Promise<string | undefined> => {
        const timeoutMs = () =>
          Math.min(
            limits.downMs,
            Math.max(1, Math.floor(request.deadlineMs - elapsed())),
          );
        const down = await runStack(
          ["bash", join(stackRoot, "scripts/dev-stack.sh"), "down"],
          timeoutMs(),
          neverAborted,
        );
        if (down.code === 0) return undefined;
        const forced = await composeDown(project, timeoutMs());
        return forced.code === 0 ? undefined : withNewline(down.output);
      };
      const attempt = async (): Promise<BrowserSpecRun> => {
        const reapError = await reapOrphans();
        if (request.signal.aborted) return cancelled();
        if (reapError !== undefined) {
          return unavailable(reapError);
        }
        const up = await runStack(
          ["bash", join(stackRoot, "scripts/dev-stack.sh"), "up"],
          Math.min(limits.upMs, budget()),
          request.signal,
        );
        if (request.signal.aborted) return cancelled();
        if (up.code !== 0) {
          return unavailable(
            up.timedOut
              ? "the stack did not start before the check deadline"
              : `the stack did not start (exit ${up.code ?? "none"})`,
            up.output,
          );
        }
        const envText = await readFile(
          browserStackEnvFile(options.stateDir, project),
          "utf8",
        ).catch(() => undefined);
        if (envText === undefined) {
          return unavailable("the stack wrote no env file");
        }
        const stackValues = parseStackEnvironment(envText);
        const specEnvironment = {
          ...withoutDockerAccess(request.environment),
          ...withoutDockerAccess(stackValues),
          BAKERY_REAL_API: "1",
          ...(request.stillsDir === undefined ? {} : stillsEnvironment(
            request.stillsDir,
            request.stillsViewports ?? STILL_VIEWPORTS,
          )),
        };
        if (request.stillsDir !== undefined) {
          await prepareStillsDirectory(request.stillsDir);
        }
        const specBudget = budget();
        if (specBudget <= 0) {
          return unavailable(
            "the check deadline left no time to run them",
          );
        }
        const launched = launch(
          browserSpecArgv(request.specs),
          specEnvironment,
          stackLoopbackPorts(stackValues),
        );
        const specs = await run([launched.executable, ...launched.args], {
          cwd: request.worktree,
          environment: specEnvironment,
          timeoutMs: specBudget,
          signal: request.signal,
        });
        if (request.signal.aborted) return cancelled();
        const failing = failingBrowserSpecs(specs.output);
        const verdict = specs.timedOut
          ? "[bakery] the browser specs ran past the check deadline and were stopped.\n"
          : specs.code === 0
          ? "[bakery] the changed browser specs passed.\n"
          : failing.length > 0
          ? failing.map((spec) => `[bakery] failing browser spec: ${spec}\n`)
            .join("")
          : `[bakery] the browser specs failed (exit ${
            specs.code ?? "none"
          }) and Playwright named no spec.\n`;
        const stills = request.stillsDir === undefined
          ? undefined
          : await collectStills(request.stillsDir);
        const stillsNote = stills === undefined
          ? ""
          : stillsReport(request.headSha ?? "an unknown revision", stills);
        return {
          outcome: specs.code === 0 && !specs.timedOut ? "passed" : "failed",
          exitCode: specs.timedOut ? null : specs.code,
          timedOut: specs.timedOut,
          failing,
          report: `${header}${
            withNewline(specs.output)
          }${verdict}${stillsNote}`,
          durationMs: elapsed(),
          ...(stills === undefined ? {} : { stills }),
        };
      };
      try {
        let outcome: BrowserSpecRun;
        try {
          outcome = await attempt();
        } catch (error) {
          await tearDown();
          throw error;
        }
        const downError = await tearDown();
        return downError === undefined ? outcome : result(
          "teardown_failed",
          `${downError}[bakery] the stack ${project} did not come down; the check stops here.\n`,
        );
      } finally {
        await lock.close();
      }
    },
  };
}
