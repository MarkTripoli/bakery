import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const BROWSER_STACK_ENVIRONMENT_NAME = "BAKERY_WORKER_BROWSER_STACK";
export const BROWSER_STACK_LOCK_DIRECTORY = "browser-stack.lock";
export const BROWSER_SPEC_WORKERS = 2;
export const BROWSER_SPEC_FILE_LIMIT = 50;

const WEB_DIRECTORY = "apps/web/";
const BROWSER_SPEC =
  /^apps\/web\/tests\/[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*\.spec\.ts$/;
const FAILING_SPEC_LINE =
  /^\s*\d+\) (?:\[[^\]]+\] › )?(tests\/[A-Za-z0-9._@+/-]+\.spec\.ts):\d+:\d+ › /gm;
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;
const OUTPUT_TAIL_CHARACTERS = 64 * 1024;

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

export type BrowserSpecRun = {
  readonly outcome: "passed" | "failed" | "stack_unavailable" | "aborted";
  readonly exitCode: number | null;
  readonly failing: readonly string[];
  readonly report: string;
  readonly durationMs: number;
};

export type BrowserSpecRequest = {
  readonly worktree: string;
  readonly specs: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly deadlineMs: number;
  readonly signal: AbortSignal;
};

export type BrowserSpecRunner = {
  readonly run: (request: BrowserSpecRequest) => Promise<BrowserSpecRun>;
};

export type BrowserSpecRunnerOptions = {
  readonly stateDir: string;
  readonly process?: BrowserProcess;
  readonly limits?: Partial<BrowserStackLimits>;
  readonly projectName?: () => string;
  readonly isAlive?: (pid: number) => boolean;
};

export function selectChangedBrowserSpecs(
  paths: readonly string[],
): readonly string[] {
  return [...new Set(paths)]
    .filter((path) =>
      BROWSER_SPEC.test(path) && !path.split("/").includes("..")
    )
    .sort()
    .slice(0, BROWSER_SPEC_FILE_LIMIT);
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

export function parseStackEnvironment(text: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = ENV_LINE.exec(line.trim());
    if (match !== null) parsed[match[1]!] = match[2]!;
  }
  return parsed;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function browserSpecsNotRunNotice(count: number): string {
  return `\n[bakery] ${
    plural(count, "changed browser spec")
  } not run: this worker has no browser stack (set ${BROWSER_STACK_ENVIRONMENT_NAME}=1 on a machine with Docker, pnpm and Chromium).\n`;
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_CHARACTERS
    ? text.slice(text.length - OUTPUT_TAIL_CHARACTERS)
    : text;
}

function lastLine(text: string): string {
  return text.trim().split("\n").pop()?.trim() ?? "";
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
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
    const timer = setTimeout(killGroup, options.timeoutMs);
    options.signal.addEventListener("abort", killGroup, { once: true });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", killGroup);
      killGroup();
      resolve({ code, output });
    };
    child.on("error", (error) => {
      output = tail(`${output}${error.message}\n`);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });

async function acquireStackLock(
  lockDirectory: string,
  limits: BrowserStackLimits,
  isAlive: (pid: number) => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  const ownerFile = join(lockDirectory, "owner");
  const giveUpAt = Date.now() + limits.lockWaitMs;
  while (!signal.aborted) {
    try {
      await mkdir(lockDirectory);
      await writeFile(ownerFile, String(process.pid));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const owner = Number.parseInt(
      await readFile(ownerFile, "utf8").catch(() => ""),
      10,
    );
    if (Number.isInteger(owner) && owner > 0 && !isAlive(owner)) {
      await rm(lockDirectory, { recursive: true, force: true });
      continue;
    }
    if (Date.now() >= giveUpAt) return false;
    await delay(limits.lockPollMs, signal);
  }
  return false;
}

function stackProjectName(): string {
  return `bakery-check-${crypto.randomUUID().slice(0, 12)}`;
}

export function createBrowserSpecRunner(
  options: BrowserSpecRunnerOptions,
): BrowserSpecRunner {
  const limits = { ...BROWSER_STACK_LIMITS, ...options.limits };
  const run = options.process ?? spawnBrowserProcess;
  const isAlive = options.isAlive ?? defaultIsAlive;
  const lockDirectory = join(options.stateDir, BROWSER_STACK_LOCK_DIRECTORY);
  return {
    async run(request) {
      const startedAt = performance.now();
      const elapsed = () =>
        Math.max(0, Math.round(performance.now() - startedAt));
      const header = `\n[bakery] running ${
        plural(request.specs.length, "changed browser spec")
      } against a per-run stack with ${BROWSER_SPEC_WORKERS} workers:\n${
        request.specs.map((spec) => `  ${spec}\n`).join("")
      }`;
      const unavailable = (why: string, detail = ""): BrowserSpecRun => ({
        outcome: "stack_unavailable",
        exitCode: null,
        failing: [],
        report: `${header}${detail}[bakery] browser specs not run: ${why}\n`,
        durationMs: elapsed(),
      });
      await mkdir(options.stateDir, { recursive: true });
      const locked = await acquireStackLock(
        lockDirectory,
        limits,
        isAlive,
        request.signal,
      );
      if (request.signal.aborted) {
        if (locked) await rm(lockDirectory, { recursive: true, force: true });
        return {
          ...unavailable("the check was cancelled"),
          outcome: "aborted",
        };
      }
      if (!locked) {
        return unavailable("another stack held this machine for too long");
      }
      const project = (options.projectName ?? stackProjectName)();
      const stackEnvironment = {
        ...request.environment,
        BAKERY_STACK_PROJECT: project,
        XDG_RUNTIME_DIR: request.environment.TMPDIR ?? options.stateDir,
        ...(process.env.DOCKER_HOST === undefined
          ? {}
          : { DOCKER_HOST: process.env.DOCKER_HOST }),
      };
      const stack = (action: "up" | "down", timeoutMs: number) =>
        run(["bash", "scripts/dev-stack.sh", action], {
          cwd: request.worktree,
          environment: stackEnvironment,
          timeoutMs,
          signal: action === "down"
            ? new AbortController().signal
            : request.signal,
        });
      try {
        const up = await stack("up", Math.min(limits.upMs, request.deadlineMs));
        if (request.signal.aborted) {
          return {
            ...unavailable("the check was cancelled"),
            outcome: "aborted",
          };
        }
        if (up.code !== 0) {
          return unavailable(
            `the stack did not start (exit ${up.code ?? "none"})`,
            up.output.endsWith("\n") || up.output === ""
              ? up.output
              : `${up.output}\n`,
          );
        }
        const envText = await readFile(lastLine(up.output), "utf8").catch(
          () => undefined,
        );
        if (envText === undefined) {
          return unavailable("the stack wrote no env file");
        }
        const specs = await run(browserSpecArgv(request.specs), {
          cwd: request.worktree,
          environment: {
            ...request.environment,
            ...parseStackEnvironment(envText),
            BAKERY_REAL_API: "1",
          },
          timeoutMs: Math.max(1, request.deadlineMs - elapsed()),
          signal: request.signal,
        });
        if (request.signal.aborted) {
          return {
            ...unavailable("the check was cancelled"),
            outcome: "aborted",
          };
        }
        const failing = failingBrowserSpecs(specs.output);
        const verdict = specs.code === 0
          ? "[bakery] the changed browser specs passed.\n"
          : failing.length > 0
          ? failing.map((spec) => `[bakery] failing browser spec: ${spec}\n`)
            .join("")
          : `[bakery] the browser specs failed (exit ${
            specs.code ?? "none"
          }) and Playwright named no spec.\n`;
        const body = specs.output.endsWith("\n") || specs.output === ""
          ? specs.output
          : `${specs.output}\n`;
        return {
          outcome: specs.code === 0 ? "passed" : "failed",
          exitCode: specs.code,
          failing,
          report: `${header}${body}${verdict}`,
          durationMs: elapsed(),
        };
      } finally {
        await stack("down", limits.downMs);
        await rm(lockDirectory, { recursive: true, force: true });
      }
    },
  };
}
