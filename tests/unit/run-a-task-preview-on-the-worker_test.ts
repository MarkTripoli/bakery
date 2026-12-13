import { test } from "node:test";
import { join } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  committedScratch,
  stateWithCredentials,
} from "../helpers/deterministic-checks/runner-fixture.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import { exitCodeOf } from "../../apps/web/src/pages/task-tools/task-preview-state.ts";
import {
  createPreviewExecutor,
  PREVIEW_RUN_ACTION,
  type PreviewClient,
} from "../../apps/worker/src/preview-job.ts";
import {
  listeningInodes,
  portsNamedInLog,
  sessionOfStat,
} from "../../apps/worker/src/preview-port.ts";
import type { LoopbackGrants } from "../../apps/worker/src/net-guard.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const ANNOUNCED_PORT = 40_000 + Math.floor(Math.random() * 20_000);

const LIMITS = {
  portSearchMs: 1500,
  lifetimeMs: 60_000,
  pollMs: 50,
  progressMs: 100,
  teardownWaitMs: 3000,
};

function longRunning(announce: boolean, pidFile: string): string {
  const script = [
    `require("node:fs").writeFileSync(${
      JSON.stringify(pidFile)
    }, String(process.pid));`,
    announce
      ? `console.log("Local: http://localhost:${ANNOUNCED_PORT}/");`
      : "",
    "setInterval(() => {}, 1000);",
  ].join(" ");
  return `node -e '${script}'`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function pidOf(file: string): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const text = await readFile(file, "utf8").catch(() => "");
    if (text !== "") return Number(text);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the command never wrote its pid");
}

type Recorded = {
  readonly events: string[];
  readonly progress: Record<string, unknown>[];
  readonly registered: Record<string, unknown>[];
  readonly tunnelPorts: number[];
  answer: "recorded" | "stopped";
  tunnelFails: boolean;
  registerFails: boolean;
  onRegistered?: () => void;
  closeTunnel?: () => void;
};

function recordingClient(): { client: PreviewClient; recorded: Recorded } {
  const recorded: Recorded = {
    events: [],
    progress: [],
    registered: [],
    tunnelPorts: [],
    answer: "recorded",
    tunnelFails: false,
    registerFails: false,
  };
  const client: PreviewClient = {
    reportPreviewProgress(_attemptId, body) {
      recorded.progress.push(body as unknown as Record<string, unknown>);
      return Promise.resolve({ value: { status: recorded.answer } });
    },
    registerPreview(_attemptId, body) {
      recorded.events.push("register");
      if (recorded.registerFails) return Promise.reject(new Error("refused"));
      recorded.registered.push(body as unknown as Record<string, unknown>);
      recorded.onRegistered?.();
      return Promise.resolve();
    },
    openPreviewTunnel(_attemptId, _proof, port) {
      recorded.events.push("tunnel");
      if (recorded.tunnelFails) return Promise.reject(new Error("refused"));
      recorded.tunnelPorts.push(port);
      return Promise.resolve({
        closed: new Promise<void>((resolve) => {
          recorded.closeTunnel = resolve;
        }),
        close() {},
      });
    },
  };
  return { client, recorded };
}

const inner: WorkerExecutor = {
  supportedActions: ["agent.freeform"],
  execute() {
    return Promise.resolve({ status: "completed", result: { inner: true } });
  },
};

async function fixture(
  command: (pidFile: string) => string,
  options: {
    port?: number | null;
    limits?: Partial<typeof LIMITS>;
    listening?: number;
    loopback?: LoopbackGrants;
    sessionPorts?: number[];
  } = {},
) {
  const scratch = await committedScratch({ "README.md": "preview\n" });
  const state = await stateWithCredentials();
  const pidFile = join(scratch.markers, "pid");
  const assignment = {
    ...localAssignment(),
    action: PREVIEW_RUN_ACTION,
    input: {
      startId: crypto.randomUUID(),
      repositoryId: crypto.randomUUID(),
      revision: scratch.revision,
      command: command(pidFile),
      port: options.port ?? null,
    },
  } as JobAssignment;
  const { client, recorded } = recordingClient();
  const listening = options.listening ?? ANNOUNCED_PORT;
  const executor = createPreviewExecutor(inner, {
    repository: () => Promise.resolve(scratch.dir),
    stateDir: state.stateDir,
    client,
    redactionSecrets: ["super-secret-token"],
    limits: { ...LIMITS, ...options.limits },
    findPorts: () => Promise.resolve(options.sessionPorts ?? []),
    acceptsConnections: (port) => Promise.resolve(port === listening),
    ...(options.loopback === undefined ? {} : { loopback: options.loopback }),
  });
  return { assignment, executor, recorded, scratch, state, pidFile };
}

test("the log names the local ports a dev server prints", () => {
  assertEquals(
    portsNamedInLog(
      "Local: http://localhost:5173/\nNetwork: http://0.0.0.0:5173\nws://127.0.0.1:24678 and http://localhost:80",
    ),
    [5173, 24678],
  );
});

test("a process stat line gives its session id even when the name has spaces", () => {
  assertEquals(
    sessionOfStat("1234 (my dev) server) S 1 1234 1234 0 -1"),
    1234,
  );
  assertEquals(sessionOfStat("garbage"), undefined);
});

test("only listening sockets owned by the session count", () => {
  const table = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 555 1 0",
    "   1: 0100007F:1F91 00000000:0000 01 00000000:00000000 00:00000000 00000000  1000        0 555 1 0",
    "   2: 0100007F:1F92 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 999 1 0",
  ].join("\n");
  assertEquals(listeningInodes(table, new Set(["555"])), [8080]);
});

test("a non-preview action goes to the wrapped executor", async () => {
  const { assignment, executor } = await fixture(() => "true");
  const outcome = await executor.execute(
    { ...assignment, action: "agent.freeform" } as JobAssignment,
    new AbortController().signal,
  );
  assertEquals(outcome, { status: "completed", result: { inner: true } });
  assert(executor.supportedActions?.includes(PREVIEW_RUN_ACTION));
});

test("the tunnel opens before the preview registers, and a stop ends the command", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture((file) =>
    longRunning(true, file)
  );
  const stop = new AbortController();
  recorded.onRegistered = () => stop.abort();
  const outcome = await executor.execute(assignment, stop.signal);
  assertEquals(outcome.status, "canceled");
  assertEquals(recorded.events, ["tunnel", "register"]);
  const registered = recorded.registered[0]!;
  assertEquals(registered.upstreamPort, ANNOUNCED_PORT);
  assertEquals(recorded.tunnelPorts, [ANNOUNCED_PORT]);
  assertEquals(
    registered.headSha,
    (assignment.input as { revision: string }).revision,
  );
  assert(/^[a-z0-9][a-z0-9-]{6,62}[a-z0-9]$/.test(String(registered.routeKey)));
  assertEquals(recorded.progress[0]!.phase, "starting");
  assertEquals(alive(await pidOf(pidFile)), false);
});

test("the dev server port is permitted through the net guard while the preview runs and released after", async () => {
  const held = new Set<number>();
  const everPermitted: number[] = [];
  const loopback: LoopbackGrants = {
    permitConnect(port) {
      held.add(port);
      everPermitted.push(port);
      return () => void held.delete(port);
    },
  };
  const { assignment, executor, recorded } = await fixture(
    (file) => longRunning(true, file),
    { loopback, sessionPorts: [ANNOUNCED_PORT] },
  );
  const stop = new AbortController();
  let heldWhileRegistered: number[] = [];
  recorded.onRegistered = () => {
    heldWhileRegistered = [...held];
    stop.abort();
  };
  await executor.execute(assignment, stop.signal);
  assertEquals(heldWhileRegistered, [ANNOUNCED_PORT]);
  assertEquals(everPermitted, [ANNOUNCED_PORT]);
  assertEquals([...held], []);
});

test("a port the command names or is configured with but its session does not listen on is never permitted", async () => {
  const requested: number[] = [];
  const loopback: LoopbackGrants = {
    permitConnect(port) {
      requested.push(port);
      return () => undefined;
    },
  };
  for (const port of [null, ANNOUNCED_PORT]) {
    const { assignment, executor } = await fixture(
      (file) => longRunning(true, file),
      {
        loopback,
        port,
        listening: ANNOUNCED_PORT,
        sessionPorts: [],
        limits: { portSearchMs: 600 },
      },
    );
    const outcome = await executor.execute(
      assignment,
      new AbortController().signal,
    );
    assertEquals(outcome.status, "failed");
  }
  assertEquals(requested, []);
});

test("a port that does not answer is not left permitted", async () => {
  const held = new Set<number>();
  const loopback: LoopbackGrants = {
    permitConnect(port) {
      held.add(port);
      return () => void held.delete(port);
    },
  };
  const { assignment, executor } = await fixture(
    (file) => longRunning(true, file),
    {
      loopback,
      listening: 1,
      sessionPorts: [ANNOUNCED_PORT],
      limits: { portSearchMs: 600 },
    },
  );
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals([...held], []);
});

test("a job of an unknown kind is refused and starts nothing", async () => {
  const { assignment, executor, recorded } = await fixture((file) =>
    longRunning(false, file)
  );
  (assignment.input as Record<string, unknown>).kind = "desktop";
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.events, []);
});

test("a port given in the command's settings is the one that is tunneled", async () => {
  const { assignment, executor, recorded } = await fixture(
    (file) => longRunning(false, file),
    { port: 4321, listening: 4321 },
  );
  const stop = new AbortController();
  recorded.onRegistered = () => stop.abort();
  await executor.execute(assignment, stop.signal);
  assertEquals(recorded.tunnelPorts, [4321]);
});

test("a command that exits reports the exit code and its output", async () => {
  const { assignment, executor, recorded } = await fixture(
    () => 'echo "boot failed with super-secret-token"; exit 3',
  );
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  const failure = recorded.progress.at(-1)!;
  assertEquals(failure.phase, "failed");
  assertEquals(failure.failureCode, "command_exited");
  assertEquals(failure.failureDetail, "The command exited with code 3.");
  assertEquals(exitCodeOf(failure.failureDetail), 3);
  assert(String(failure.logTail).includes("boot failed with [redacted]"));
  assert(!String(failure.logTail).includes("super-secret-token"));
  assertEquals(recorded.events, []);
});

test("no port within the limit fails the preview and ends the command", async () => {
  const { assignment, executor, recorded, pidFile, state } = await fixture(
    (file) => longRunning(false, file),
  );
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "port_not_found");
  assertEquals(recorded.events, []);
  assertEquals(alive(await pidOf(pidFile)), false);
  const homes = await readdir(join(state.stateDir, "preview-homes"));
  assertEquals(homes.length, 0);
});

test("a tunnel that will not open fails the preview before anything registers", async () => {
  const { assignment, executor, recorded } = await fixture((file) =>
    longRunning(true, file)
  );
  recorded.tunnelFails = true;
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "tunnel_failed");
  assertEquals(recorded.events, ["tunnel"]);
});

test("a tunnel the server closes because a person stopped the preview ends as stopped, not failed", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture((file) =>
    longRunning(true, file)
  );
  recorded.onRegistered = () => {
    recorded.answer = "stopped";
    setTimeout(() => recorded.closeTunnel?.(), 50);
  };
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome, {
    status: "completed",
    result: { reason: "stopped" },
  });
  assert(
    recorded.progress.every((progress) => progress.phase !== "failed"),
    "a stop is not recorded as a failure",
  );
  assertEquals(alive(await pidOf(pidFile)), false);
});

test("a tunnel that drops while nobody stopped the preview still fails it", async () => {
  const { assignment, executor, recorded } = await fixture((file) =>
    longRunning(true, file)
  );
  recorded.onRegistered = () => {
    setTimeout(() => recorded.closeTunnel?.(), 50);
  };
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "tunnel_failed");
});

test("a registration the server refuses fails the preview", async () => {
  const { assignment, executor, recorded } = await fixture((file) =>
    longRunning(true, file)
  );
  recorded.registerFails = true;
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "register_failed");
});

test("a person who stopped the preview while it loads ends the command", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture((file) =>
    longRunning(false, file)
  );
  const running = executor.execute(assignment, new AbortController().signal);
  const pid = await pidOf(pidFile);
  recorded.answer = "stopped";
  assertEquals(await running, {
    status: "completed",
    result: { reason: "stopped" },
  });
  assertEquals(alive(pid), false);
});

test("the time limit ends a ready preview", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture(
    (file) => longRunning(true, file),
    { limits: { lifetimeMs: 300 } },
  );
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome, {
    status: "completed",
    result: { reason: "time_limit" },
  });
  assertEquals(recorded.events, ["tunnel", "register"]);
  assertEquals(alive(await pidOf(pidFile)), false);
});

test("a worker with no state folder refuses to start a preview", async () => {
  const { assignment, scratch } = await fixture(() => "true");
  const { client, recorded } = recordingClient();
  const executor = createPreviewExecutor(inner, {
    repository: () => Promise.resolve(scratch.dir),
    stateDir: undefined,
    client,
  });
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.events, []);
});

test("a commit that cannot be checked out fails with checkout_failed", async () => {
  const { assignment, executor, recorded } = await fixture(() => "true");
  const outcome = await executor.execute(
    {
      ...assignment,
      input: { ...(assignment.input as object), revision: "0".repeat(40) },
    } as JobAssignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "checkout_failed");
});
