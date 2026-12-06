import { type ChildProcess, spawn as spawnProcess } from "node:child_process";
import { constants } from "node:os";
import process from "node:process";
import {
  type CgroupLease,
  provisionDelegatedCgroupV2,
} from "./lib/cgroup-v2.ts";
import {
  AGENTS_CHANGED_EXIT_CODE,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../apps/worker/src/config.ts";

export type StackMode = "dev" | "start";

export type Service = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly clearEnv: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly restartExitCode?: number;
};

export type StackExitStatus = {
  readonly success: boolean;
  readonly code: number;
  readonly signal: NodeJS.Signals | null;
};

type Exiting = { readonly status: Promise<StackExitStatus> };

type StackChild = Exiting & { kill(signal: NodeJS.Signals): void };

function launch(service: Service): StackChild {
  const child: ChildProcess = spawnProcess(service.command, [...service.args], {
    cwd: service.cwd,
    env: service.clearEnv
      ? { ...service.env }
      : { ...process.env, ...service.env },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const status = new Promise<StackExitStatus>((resolve) => {
    child.once("error", (error) => {
      console.error(error.message);
      resolve({ success: false, code: 127, signal: null });
    });
    child.once("close", (code, signal) => {
      const exitCode = code ?? 128 + (signal ? constants.signals[signal] : 0);
      resolve({ success: exitCode === 0, code: exitCode, signal });
    });
  });
  return { status, kill: (signal) => void child.kill(signal) };
}

export async function statusAfterRestarts<Child extends Exiting>(
  first: Child,
  restartExitCode: number | undefined,
  respawn: () => Child,
  stopping: () => boolean,
): Promise<StackExitStatus> {
  let child = first;
  for (;;) {
    const status = await child.status;
    if (stopping() || status.code !== restartExitCode) return status;
    try {
      child = respawn();
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      return status;
    }
  }
}

function readWebHost(value: string | undefined): string {
  const host = value?.trim() || "127.0.0.1";
  if (/\s/.test(host)) throw new Error("WEB_HOST_INVALID");
  return host;
}

function readWebPort(value: string | undefined): number {
  const source = value?.trim() || "5173";
  if (!/^\d+$/.test(source)) throw new Error("WEB_PORT_INVALID");
  const port = Number(source);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("WEB_PORT_INVALID");
  }
  return port;
}

function selectEnvironment(
  inherited: Record<string, string>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    names
      .filter((name) => inherited[name] !== undefined)
      .map((name) => [name, inherited[name]]),
  );
}

export function createStackServices({
  mode,
  root,
  inherited,
}: {
  mode: StackMode;
  root: string;
  inherited: Record<string, string>;
}): readonly Service[] {
  const webHost = readWebHost(inherited.BAKERY_WEB_HOST);
  const webPort = readWebPort(inherited.BAKERY_WEB_PORT);
  const webEnv = selectEnvironment(inherited, [
    "PATH",
    "HOME",
    "TMPDIR",
    "BAKERY_WEB_HOST",
    "BAKERY_WEB_PORT",
    "BAKERY_SERVER_HOST",
    "BAKERY_SERVER_PORT",
    "BAKERY_ENV",
    "VITE_SENTRY_DSN",
    "VITE_SENTRY_ENABLED",
    "VITE_SENTRY_ENVIRONMENT",
    "VITE_SENTRY_RELEASE",
    "VITE_SENTRY_TRACES_SAMPLE_RATE",
    ...(mode === "start"
      // `start` builds before it previews, so an instrumented local build
      // needs its upload declaration along with the target and token.
      ? [
        "SENTRY_UPLOAD_SOURCEMAPS",
        "SENTRY_AUTH_TOKEN",
        "SENTRY_ORG",
        "SENTRY_PROJECT",
      ]
      : []),
  ]);
  webEnv.BAKERY_WEB_HOST = webHost;
  webEnv.BAKERY_WEB_PORT = String(webPort);

  const services: Service[] = [{
    command: "bash",
    args: ["scripts/run-main.sh"],
    cwd: `${root}apps/server`,
    clearEnv: false,
    env: inherited,
  }];

  if (inherited.BAKERY_WORKER_PROFILE?.trim() === "worker") {
    const workerHost = inherited.BAKERY_SERVER_HOST?.trim() || "127.0.0.1";
    const workerPort = inherited.BAKERY_SERVER_PORT?.trim() || "8000";
    const workerEnvironmentNames = inherited.BAKERY_ENV?.trim() === "production"
      ? WORKER_RUNTIME_ENVIRONMENT_NAMES.filter((name) =>
        name !== "BAKERY_WORKER_NATIVE_SMOKE"
      )
      : WORKER_RUNTIME_ENVIRONMENT_NAMES;
    const workerEnv = selectEnvironment(inherited, workerEnvironmentNames);
    workerEnv.BAKERY_SERVER_URL ||= `http://${workerHost}:${workerPort}`;
    workerEnv.BAKERY_WORKER_CAPABILITIES ||= "git";
    services.push({
      command: "bash",
      args: ["scripts/run-worker.sh"],
      cwd: `${root}apps/worker`,
      clearEnv: true,
      env: workerEnv,
      restartExitCode: AGENTS_CHANGED_EXIT_CODE,
    });
  }

  services.push({
    command: "pnpm",
    args: ["--filter", "@bakery/web", mode],
    cwd: root,
    clearEnv: true,
    env: webEnv,
  });
  return services;
}

export async function runStack(
  mode: StackMode,
  servicesFor: typeof createStackServices = createStackServices,
): Promise<never> {
  const root = decodeURIComponent(new URL("..", import.meta.url).pathname);
  const inherited = { ...process.env } as Record<string, string>;
  let cgroupLease: CgroupLease | undefined;
  if (
    inherited.BAKERY_WORKER_PROFILE?.trim() === "worker" &&
    !inherited.BAKERY_WORKER_CGROUP_ROOT?.trim()
  ) {
    cgroupLease = await provisionDelegatedCgroupV2();
    inherited.BAKERY_WORKER_CGROUP_ROOT = cgroupLease.root;
  }
  let services: readonly Service[];
  try {
    services = servicesFor({ mode, root, inherited });
  } catch (error) {
    await cgroupLease?.release();
    throw error;
  }
  let children: StackChild[];
  try {
    children = services.map(launch);
  } catch (error) {
    await cgroupLease?.release();
    throw error;
  }

  let stopping = false;
  let probing = false;
  let cgroupReleased = false;
  const parentPid = process.ppid;
  const releaseCgroup = async (): Promise<boolean> => {
    if (cgroupReleased || !cgroupLease) return true;
    cgroupReleased = true;
    try {
      await cgroupLease.release();
      return true;
    } catch (error) {
      console.error(
        error instanceof Error ? error.message : "WORKER_CGROUP_CLEANUP_FAILED",
      );
      return false;
    }
  };
  const monitor = setInterval(() => {
    if (stopping || parentPid <= 1 || probing) return;
    probing = true;
    try {
      process.kill(parentPid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") {
        void stopAll("SIGTERM", 0);
      }
    } finally {
      probing = false;
    }
  }, 250);

  let stopped: Promise<void> | undefined;
  function stopAll(signal: NodeJS.Signals, exitCode: number): Promise<void> {
    return stopped ??= stop(signal, exitCode);
  }
  async function stop(signal: NodeJS.Signals, exitCode: number): Promise<void> {
    stopping = true;
    clearInterval(monitor);
    for (const child of children) {
      try {
        child.kill(signal);
      } catch {
        // The child may have exited between the status check and the signal.
      }
    }
    const statuses = children.map((child) => child.status);
    await Promise.race([
      Promise.all(statuses),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    for (const child of children) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already stopped.
      }
    }
    await Promise.all(statuses);
    const cleanupSucceeded = await releaseCgroup();
    process.exit(cleanupSucceeded ? exitCode : 1);
  }

  process.on("SIGTERM", () => void stopAll("SIGTERM", 0));
  process.on("SIGINT", () => void stopAll("SIGINT", 0));

  // pnpm does not forward SIGTERM to descendants. Reap the stack when its
  // parent disappears so root commands cannot strand a child service.
  const firstExit = await Promise.race(
    children.map((child, index) =>
      statusAfterRestarts(
        child,
        services[index].restartExitCode,
        () => {
          const relaunch = servicesFor({ mode, root, inherited })[index];
          children[index] = launch(relaunch);
          return children[index];
        },
        () => stopping,
      )
    ),
  );
  await stopAll("SIGTERM", firstExit.success ? 0 : 1);
  throw new Error("STACK_STOP_FAILED");
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== "dev" && mode !== "start") {
    console.error("Expected one of: dev, start");
    process.exit(2);
  }
  await runStack(mode);
}
