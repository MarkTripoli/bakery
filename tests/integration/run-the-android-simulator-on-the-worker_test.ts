import { test } from "node:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import { stateWithCredentials } from "../helpers/deterministic-checks/runner-fixture.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { spawnHarnessProcess } from "../../apps/worker/src/harness-common.ts";
import { killHarnessProcessGroup } from "../../apps/worker/src/process-group.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import {
  type AndroidEmulatorSetup,
  androidLaunchGrants,
  probeAndroidEmulator,
} from "../../apps/worker/src/android-emulator.ts";
import {
  createPreviewExecutor,
  PREVIEW_RUN_ACTION,
  type PreviewClient,
} from "../../apps/worker/src/preview-job.ts";
import type { ScreenshotHandler } from "../../apps/worker/src/simulator-job.ts";
import type { LoopbackGrants } from "../../apps/worker/src/net-guard.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const PNG_HEAD = "89504e470d0a1a0a";
const SERVED_PORT = 45_321;
const NO_APP = "0".repeat(40);

const LIMITS = {
  bootTimeoutMs: 3000,
  lifetimeMs: 60_000,
  pollMs: 50,
  progressMs: 100,
  teardownWaitMs: 3000,
  adbTimeoutMs: 5000,
};

const EMULATOR_STUB = (pidFile: string, exitAfter: boolean) =>
  [
    "#!/bin/sh",
    `echo $ > ${pidFile}`,
    `echo "$HOME|$@" > ${pidFile}.launch`,
    "echo 'emulator: starting super-secret-token'",
    exitAfter ? "exit 4" : "exec sleep 600",
    "",
  ].join("\n");

const SCREEN_HEADER =
  "\\211PNG\\r\\n\\032\\n\\000\\000\\000\\015IHDR\\000\\000\\004\\070\\000\\000\\011\\140";

const ADB_STUB = (bootAfterCalls: number, counter: string, log: string) =>
  [
    "#!/bin/sh",
    "shift 2",
    'case "$*" in',
    '  "shell getprop sys.boot_completed")',
    `    n=$(cat ${counter} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${counter}`,
    `    if [ "$n" -ge ${bootAfterCalls} ]; then echo 1; else echo; fi;;`,
    '  "shell getprop ro.product.model") echo "Pixel 9";;',
    '  "shell getprop ro.build.version.release") echo 16;;',
    `  "exec-out screencap -p") echo capture >> ${log}; printf '${SCREEN_HEADER}';;`,
    `  "shell wm size") echo "Physical size: 1080x2400";;`,
    `  "shell input keyevent 187") exit 1;;`,
    `  "shell input "*) echo "$*" >> ${log};;`,
    "esac",
    "",
  ].join("\n");

type Recorded = {
  readonly events: string[];
  readonly progress: Record<string, unknown>[];
  readonly registered: Record<string, unknown>[];
  readonly tunnelPorts: number[];
  readonly tunnelHeaders: Array<Readonly<Record<string, string>> | undefined>;
  answer: "recorded" | "stopped";
  tunnelFails: boolean;
  onRegistered?: () => void;
};

function recordingClient(): { client: PreviewClient; recorded: Recorded } {
  const recorded: Recorded = {
    events: [],
    progress: [],
    registered: [],
    tunnelPorts: [],
    tunnelHeaders: [],
    answer: "recorded",
    tunnelFails: false,
  };
  const client: PreviewClient = {
    reportPreviewProgress(_attemptId, body) {
      recorded.progress.push(body as unknown as Record<string, unknown>);
      return Promise.resolve({ value: { status: recorded.answer } });
    },
    registerPreview(_attemptId, body) {
      recorded.events.push("register");
      recorded.registered.push(body as unknown as Record<string, unknown>);
      recorded.onRegistered?.();
      return Promise.resolve();
    },
    openPreviewTunnel(_attemptId, _proof, port, upstreamHeaders) {
      recorded.events.push("tunnel");
      if (recorded.tunnelFails) return Promise.reject(new Error("refused"));
      recorded.tunnelPorts.push(port);
      recorded.tunnelHeaders.push(upstreamHeaders);
      return Promise.resolve({
        closed: new Promise<void>(() => undefined),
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
    if (text.trim() !== "") return Number(text);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the emulator never wrote its pid");
}

type LoopbackLog = {
  readonly events: string[];
  readonly grants: LoopbackGrants;
};

function loopbackLog(): LoopbackLog {
  const events: string[] = [];
  return {
    events,
    grants: {
      permitConnect(port) {
        events.push(`connect:${port}`);
        return () => void events.push(`release-connect:${port}`);
      },
      permitListen() {
        events.push("listen");
        return () => void events.push("release-listen");
      },
    },
  };
}

async function fixture(
  options: {
    loopback?: LoopbackGrants;
    bootAfterCalls?: number;
    emulatorExits?: boolean;
    state?: AndroidEmulatorSetup["state"];
    limits?: Partial<typeof LIMITS>;
    kind?: "simulator" | "web";
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "bakery-sim-"));
  const served: { handler?: ScreenshotHandler } = {};
  const emulator = join(dir, "emulator");
  const adb = join(dir, "adb");
  const pidFile = join(dir, "pid");
  await writeFile(
    emulator,
    EMULATOR_STUB(pidFile, options.emulatorExits === true),
  );
  await writeFile(
    adb,
    ADB_STUB(
      options.bootAfterCalls ?? 1,
      join(dir, "count"),
      join(dir, "adb.log"),
    ),
  );
  await chmod(emulator, 0o755);
  await chmod(adb, 0o755);
  const state = await stateWithCredentials();
  const setup: AndroidEmulatorSetup = {
    state: options.state ?? "ready",
    sdkRoot: null,
    emulator,
    adb,
    avd: "Pixel_9_API_36",
    avdHome: join(dir, "avd"),
  };
  const assignment = {
    ...localAssignment(),
    action: PREVIEW_RUN_ACTION,
    input: {
      startId: crypto.randomUUID(),
      repositoryId: crypto.randomUUID(),
      revision: NO_APP,
      command: "android-emulator",
      port: null,
      kind: options.kind ?? "simulator",
      device: null,
    },
  } as JobAssignment;
  const { client, recorded } = recordingClient();
  const executor = createPreviewExecutor(inner, {
    repository: () => Promise.reject(new Error("no repository")),
    stateDir: state.stateDir,
    client,
    redactionSecrets: ["super-secret-token"],
    ...(options.loopback === undefined ? {} : { loopback: options.loopback }),
    simulator: {
      setup: () => setup,
      limits: { ...LIMITS, ...options.limits },
      serve: (handler) => {
        served.handler = handler;
        return Promise.resolve({ port: SERVED_PORT, close() {} });
      },
    },
  });
  return { assignment, executor, recorded, state, pidFile, dir, served };
}

test("a ready emulator is tunneled with its screenshot and a stop ends it", async () => {
  const { assignment, executor, recorded, pidFile, state, served } =
    await fixture({ bootAfterCalls: 3 });
  const stop = new AbortController();
  let fetched:
    | { status: number; head: string; type: string | null }
    | undefined;
  recorded.onRegistered = () => {
    assertEquals(recorded.tunnelPorts, [SERVED_PORT]);
    void served.handler!(
      new Request("http://127.0.0.1/screen.png?x=1", {
        headers: recorded.tunnelHeaders[0]!,
      }),
    ).then(
      async (response) => {
        const bytes = new Uint8Array(await response.arrayBuffer());
        fetched = {
          status: response.status,
          head: [...bytes.slice(0, 8)].map((b) =>
            b.toString(16).padStart(2, "0")
          )
            .join(""),
          type: response.headers.get("content-type"),
        };
        stop.abort();
      },
    );
  };
  const outcome = await executor.execute(assignment, stop.signal);
  assertEquals(outcome.status, "canceled");
  assertEquals(recorded.events, ["tunnel", "register"]);
  assertEquals(fetched, { status: 200, head: PNG_HEAD, type: "image/png" });
  assertEquals(recorded.registered[0]!.headSha, NO_APP);
  const steps = recorded.progress.map((entry) => entry.step);
  assertEquals(steps.slice(0, 1), ["boot"]);
  assertEquals(steps.slice(-2), ["install", "open"]);
  assertEquals(recorded.progress.at(-1)!.device, "Pixel 9 · Android 16");
  assertEquals(alive(await pidOf(pidFile)), false);
  const [launchHome, ...launchArgs] =
    (await readFile(`${pidFile}.launch`, "utf8"))
      .trim().split("|");
  assert(launchHome!.startsWith(join(state.stateDir, "simulator-homes")));
  assertEquals(launchArgs.join("|").includes("console-auth"), false);
  const homes = await readdir(join(state.stateDir, "simulator-homes"));
  assertEquals(homes.length, 0);
});

test("the screenshot server may listen only while it binds and is reachable only on its own port until the emulator ends", async () => {
  const log = loopbackLog();
  const { assignment, executor, recorded } = await fixture({
    bootAfterCalls: 1,
    loopback: log.grants,
  });
  const stop = new AbortController();
  let during: string[] = [];
  recorded.onRegistered = () => {
    during = [...log.events];
    stop.abort();
  };
  await executor.execute(assignment, stop.signal);
  assertEquals(during, ["listen", "release-listen", `connect:${SERVED_PORT}`]);
  assertEquals(log.events.at(-1), `release-connect:${SERVED_PORT}`);
});

test("the screenshot server refuses a request without the session token the tunnel carries", async () => {
  const { assignment, executor, recorded, served } = await fixture();
  const stop = new AbortController();
  const statuses: number[] = [];
  recorded.onRegistered = () => {
    const [header] = Object.entries(recorded.tunnelHeaders[0]!);
    void Promise.all([
      served.handler!(new Request("http://127.0.0.1/screen.png")),
      served.handler!(
        new Request("http://127.0.0.1/screen.png", {
          headers: { [header![0]]: "not-the-token" },
        }),
      ),
      served.handler!(
        new Request("http://127.0.0.1/screen.png", {
          headers: { [header![0]]: header![1] },
        }),
      ),
    ]).then((responses) => {
      statuses.push(...responses.map((response) => response.status));
      stop.abort();
    });
  };
  await executor.execute(assignment, stop.signal);
  assertEquals(statuses.slice(0, 2), [404, 404]);
  assertEquals(recorded.tunnelHeaders[0] !== undefined, true);
  assertEquals(
    Object.values(recorded.tunnelHeaders[0]!)[0]!.length >= 32,
    true,
  );
});

test("the screenshot server answers only the screenshot path", async () => {
  const { assignment, executor, recorded, served } = await fixture();
  const stop = new AbortController();
  let other: number | undefined;
  recorded.onRegistered = () => {
    void served.handler!(
      new Request("http://127.0.0.1/anything", {
        headers: recorded.tunnelHeaders[0]!,
      }),
    ).then(
      (response) => {
        other = response.status;
        stop.abort();
      },
    );
  };
  await executor.execute(assignment, stop.signal);
  assertEquals(other, 404);
});

test("an emulator that exits before it boots fails with its output", async () => {
  const { assignment, executor, recorded } = await fixture({
    emulatorExits: true,
    bootAfterCalls: 1000,
  });
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  const failure = recorded.progress.at(-1)!;
  assertEquals(failure.phase, "failed");
  assertEquals(failure.failureCode, "emulator_exited");
  assert(String(failure.logTail).includes("starting [redacted]"));
  assert(!String(failure.logTail).includes("super-secret-token"));
  assertEquals(recorded.events, []);
});

test("an emulator that never finishes booting times out and is ended", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture({
    bootAfterCalls: 100_000,
    limits: { bootTimeoutMs: 400 },
  });
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "boot_timeout");
  assertEquals(alive(await pidOf(pidFile)), false);
});

test("a machine that is not set up reports why and starts nothing", async () => {
  for (
    const state of [
      "kvm_missing",
      "emulator_missing",
      "adb_missing",
      "avd_missing",
    ] as const
  ) {
    const { assignment, executor, recorded, pidFile } = await fixture({
      state,
    });
    const outcome = await executor.execute(
      assignment,
      new AbortController().signal,
    );
    assertEquals(outcome.status, "failed");
    assertEquals(recorded.progress.at(-1)!.failureCode, state);
    assertEquals(await stat(pidFile).catch(() => null), null);
  }
});

test("a person who stopped the emulator while it boots ends it", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture({
    bootAfterCalls: 100_000,
  });
  const running = executor.execute(assignment, new AbortController().signal);
  const pid = await pidOf(pidFile);
  recorded.answer = "stopped";
  assertEquals(await running, {
    status: "completed",
    result: { reason: "stopped" },
  });
  assertEquals(alive(pid), false);
});

test("a tunnel that will not open fails the start and ends the emulator", async () => {
  const { assignment, executor, recorded, pidFile } = await fixture();
  recorded.tunnelFails = true;
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.progress.at(-1)!.failureCode, "tunnel_failed");
  assertEquals(alive(await pidOf(pidFile)), false);
});

test("a worker without the emulator refuses a simulator job", async () => {
  const { assignment, recorded, state } = await fixture();
  const executor = createPreviewExecutor(inner, {
    repository: () => Promise.reject(new Error("no repository")),
    stateDir: state.stateDir,
    client: recordingClient().client,
  });
  const outcome = await executor.execute(
    assignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  assertEquals(recorded.events, []);
});

test("the capability probe names the first thing a machine lacks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-probe-"));
  const sdk = join(dir, "sdk");
  const home = join(dir, "home");
  const kvm = join(dir, "kvm");
  const env = { BAKERY_WORKER_ANDROID_SDK: sdk, HOME: home, PATH: "" };
  assertEquals(probeAndroidEmulator(env, kvm).state, "kvm_missing");
  await writeFile(kvm, "");
  assertEquals(probeAndroidEmulator(env, kvm).state, "emulator_missing");
  await mkdir(join(sdk, "emulator"), { recursive: true });
  await writeFile(join(sdk, "emulator", "emulator"), "#!/bin/sh\n");
  await chmod(join(sdk, "emulator", "emulator"), 0o755);
  assertEquals(probeAndroidEmulator(env, kvm).state, "adb_missing");
  await mkdir(join(sdk, "platform-tools"), { recursive: true });
  await writeFile(join(sdk, "platform-tools", "adb"), "#!/bin/sh\n");
  await chmod(join(sdk, "platform-tools", "adb"), 0o755);
  assertEquals(probeAndroidEmulator(env, kvm).state, "avd_missing");
  await mkdir(join(home, ".android", "avd"), { recursive: true });
  await writeFile(join(home, ".android", "avd", "Pixel_9.ini"), "");
  const ready = probeAndroidEmulator(env, kvm);
  assertEquals(ready.state, "ready");
  assertEquals(ready.avd, "Pixel_9");
  assertEquals(
    probeAndroidEmulator({ ...env, BAKERY_WORKER_ANDROID_AVD: "Other" }, kvm)
      .state,
    "avd_missing",
  );
});

test("the launch grants name the emulator and adb and no process wrapper", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-grants-"));
  const sdk = join(dir, "sdk");
  const env = {
    BAKERY_WORKER_ANDROID_SDK: sdk,
    HOME: join(dir, "home"),
    PATH: "",
  };
  assertEquals(androidLaunchGrants(env).run, []);
  for (
    const [folder, tool] of [["emulator", "emulator"], [
      "platform-tools",
      "adb",
    ]]
  ) {
    await mkdir(join(sdk, folder), { recursive: true });
    await writeFile(join(sdk, folder, tool), "#!/bin/sh\n");
    await chmod(join(sdk, folder, tool), 0o755);
  }
  assertEquals(androidLaunchGrants(env).run, [
    join(sdk, "emulator", "emulator"),
    join(sdk, "platform-tools", "adb"),
  ]);
});

test("a detached emulator spawn leads its own process group without a wrapper program", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-group-"));
  const child = await spawnHarnessProcess({
    executable: "/usr/bin/sleep",
    args: ["30"],
    cwd: dir,
    environment: { HOME: dir },
    leadsOwnGroup: "detached",
  });
  try {
    const stat = await readFile(`/proc/${child.pid}/stat`, "utf8");
    const [processGroup, session] = stat.slice(stat.lastIndexOf(")") + 2).split(
      " ",
    ).slice(2, 4);
    assertEquals(processGroup, String(child.pid));
    assertEquals(session, String(child.pid));
  } finally {
    await killHarnessProcessGroup(child);
    await child.status;
  }
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function whileRunning(
  act: (running: Fixture) => Promise<void>,
  options: Parameters<typeof fixture>[0] = {},
): Promise<Fixture> {
  const running = await fixture(options);
  const stop = new AbortController();
  let failure: unknown;
  running.recorded.onRegistered = () => {
    void act(running).catch((error) => {
      failure = error;
    }).finally(() => stop.abort());
  };
  await running.executor.execute(running.assignment, stop.signal);
  if (failure !== undefined) throw failure;
  return running;
}

function post(running: Fixture, body: string, token = true): Promise<Response> {
  return running.served.handler!(
    new Request("http://127.0.0.1/input", {
      method: "POST",
      headers: {
        ...(token ? running.recorded.tunnelHeaders[0]! : {}),
        "content-type": "application/json",
      },
      body,
    }),
  );
}

async function adbLog(running: Fixture): Promise<string[]> {
  return (await readFile(join(running.dir, "adb.log"), "utf8").catch(() => ""))
    .split("\n").filter((line) => line !== "");
}

test("a tap, a key and typed text reach adb as the arguments adb input expects", async () => {
  const running = await whileRunning(async (run) => {
    const answers = [
      await post(run, JSON.stringify({ kind: "tap", x: 0.5, y: 0.25 })),
      await post(run, JSON.stringify({ kind: "tap", x: 1, y: 1 })),
      await post(run, JSON.stringify({ kind: "key", key: "back" })),
      await post(run, JSON.stringify({ kind: "key", key: "home" })),
      await post(run, JSON.stringify({ kind: "key", key: "enter" })),
      await post(run, JSON.stringify({ kind: "text", text: "hello world" })),
      await post(run, JSON.stringify({ kind: "text", text: "it's $HOME;" })),
    ];
    assertEquals(answers.map((answer) => answer.status), Array(7).fill(204));
  });
  assertEquals(await adbLog(running), [
    "capture",
    "shell input tap 540 600",
    "shell input tap 1079 2399",
    "shell input keyevent 4",
    "shell input keyevent 3",
    "shell input keyevent 66",
    "shell input text 'hello%sworld'",
    "shell input text 'it'\\''s%s$HOME;'",
  ]);
});

test("input that the device cannot take or that is malformed is refused before adb runs", async () => {
  const running = await whileRunning(async (run) => {
    const refused = [
      "not json",
      JSON.stringify({ kind: "tap", x: 2, y: 0 }),
      JSON.stringify({ kind: "tap", x: 0.1 }),
      JSON.stringify({ kind: "key", key: "power" }),
      JSON.stringify({ kind: "text", text: "50%" }),
      JSON.stringify({ kind: "text", text: "caf\u00e9" }),
      JSON.stringify({ kind: "text", text: "a".repeat(501) }),
      JSON.stringify({ kind: "swipe" }),
    ];
    for (const body of refused) {
      assertEquals((await post(run, body)).status, 400, body.slice(0, 40));
    }
    assertEquals(
      (await post(
        run,
        JSON.stringify({ kind: "text", text: "a".repeat(3000) }),
      ))
        .status,
      413,
    );
    assertEquals(
      (await post(run, JSON.stringify({ kind: "key", key: "back" }), false))
        .status,
      404,
    );
  });
  assertEquals(await adbLog(running), []);
});

test("a failing adb input is answered as a bad gateway and the next input still works", async () => {
  const running = await whileRunning(async (run) => {
    assertEquals(
      (await post(run, JSON.stringify({ kind: "key", key: "overview" })))
        .status,
      502,
    );
    assertEquals(
      (await post(run, JSON.stringify({ kind: "key", key: "back" }))).status,
      204,
    );
  });
  assertEquals((await adbLog(running)).at(-1), "shell input keyevent 4");
});

test("frames requested together share one capture and a tap makes the next frame fresh", async () => {
  const running = await whileRunning(async (run) => {
    const screen = () =>
      run.served.handler!(
        new Request("http://127.0.0.1/screen.png", {
          headers: run.recorded.tunnelHeaders[0]!,
        }),
      );
    const together = await Promise.all([screen(), screen(), screen()]);
    assertEquals(together.map((answer) => answer.status), [200, 200, 200]);
    assertEquals((await adbLog(run)).filter((line) => line === "capture"), [
      "capture",
    ]);
    await post(run, JSON.stringify({ kind: "tap", x: 0.5, y: 0.5 }));
    assertEquals((await screen()).status, 200);
    assertEquals(
      (await adbLog(run)).filter((line) => line === "capture").length,
      2,
    );
  });
  assertEquals(running.recorded.events, ["tunnel", "register"]);
});
