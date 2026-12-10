import { randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type AttemptProof } from "./client.ts";
import {
  ANDROID_CONSOLE_PORT,
  type AndroidEmulatorSetup,
  type AndroidSetupReason,
} from "./android-emulator.ts";
import type { ExecutionOutcome } from "./executor.ts";
import {
  harnessCanceledOutcome,
  harnessFault,
  HarnessKillTracker,
  pumpHarnessOutput,
  spawnHarnessProcess,
} from "./harness-common.ts";
import type { LoopbackGrants } from "./net-guard.ts";
import type { NativeOutputSink } from "./native-output.ts";
import {
  type HarnessGroupTeardown,
  killHarnessProcessGroup,
} from "./process-group.ts";
import type { JobAssignment, WorkerPreviewProgressRequest } from "./types.ts";
import type { PreviewClient } from "./preview-job.ts";

export const SIMULATOR_LIMITS = Object.freeze({
  bootTimeoutMs: 240_000,
  lifetimeMs: 4 * 60 * 60 * 1000,
  pollMs: 1000,
  progressMs: 2000,
  logTailChars: 8192,
  teardownWaitMs: 5000,
  adbTimeoutMs: 15_000,
  screenshotMaxBytes: 16 * 1024 * 1024,
});

export type SimulatorLimits = {
  -readonly [Key in keyof typeof SIMULATOR_LIMITS]: number;
};

export type SimulatorOptions = {
  readonly setup: () => AndroidEmulatorSetup;
  readonly stateDir: string | undefined;
  readonly client: PreviewClient;
  readonly redactionSecrets?: readonly string[];
  readonly limits?: Partial<SimulatorLimits>;
  readonly serve?: ServeScreenshots;
  readonly loopback?: LoopbackGrants;
};

type SimulatorFailureCode =
  | AndroidSetupReason
  | "boot_timeout"
  | "emulator_exited"
  | "tunnel_failed"
  | "register_failed";

type SimulatorStep = "boot" | "install" | "open";

const FAILURE_TITLE = "The Android emulator could not start";
const SERIAL = `emulator-${ANDROID_CONSOLE_PORT}`;
const NO_APP_REVISION = "0000000000000000000000000000000000000000";
const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;?]*[ -/]*[@-~]`, "g");

const SETUP_DETAIL: Record<AndroidSetupReason, string> = {
  kvm_missing: "KVM is not turned on for this machine.",
  emulator_missing: "The Android emulator is not installed on this machine.",
  adb_missing: "adb is not installed on this machine.",
  avd_missing: "This machine has no Android virtual device.",
};

function routeKeyOf(attemptId: string): string {
  return `s${attemptId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 40);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function deviceLabel(avd: string): string {
  return avd.replaceAll("_", " ").slice(0, 100);
}

function redact(value: string, secrets: readonly string[]): string {
  let redacted = value;
  for (const secret of secrets) {
    if (secret.length >= 8) {
      redacted = redacted.split(secret).join("[redacted]");
    }
  }
  return redacted;
}

class Tail {
  #text = "";
  readonly #decoder = new TextDecoder();
  readonly #limit: number;
  readonly #secrets: readonly string[];

  constructor(limit: number, secrets: readonly string[]) {
    this.#limit = limit;
    this.#secrets = secrets;
  }

  push(chunk: Uint8Array): void {
    this.#text += this.#decoder.decode(chunk, { stream: true }).replace(
      ANSI,
      "",
    );
    if (this.#text.length > this.#limit * 4) {
      this.#text = this.#text.slice(-this.#limit * 4);
    }
  }

  text(): string {
    return redact(this.#text, this.#secrets).slice(-this.#limit);
  }
}

type ToolRun = Readonly<{ code: number | null; stdout: Uint8Array }>;

async function readAll(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("SIMULATOR_OUTPUT_TOO_LARGE");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

async function runTool(
  executable: string,
  args: readonly string[],
  environment: Readonly<{ HOME: string } & Record<string, string>>,
  cwd: string,
  limits: SimulatorLimits,
  maxBytes: number,
): Promise<ToolRun> {
  const child = await spawnHarnessProcess({
    executable,
    args,
    cwd,
    environment,
  });
  await child.stdin.close().catch(() => undefined);
  void child.stderr.cancel().catch(() => undefined);
  const timer = setTimeout(() => {
    void killHarnessProcessGroup(child);
  }, limits.adbTimeoutMs);
  try {
    const [stdout, status] = await Promise.all([
      readAll(child.stdout, maxBytes),
      child.status,
    ]);
    return { code: status.code, stdout };
  } catch {
    void killHarnessProcessGroup(child);
    return { code: null, stdout: new Uint8Array(0) };
  } finally {
    clearTimeout(timer);
  }
}

function progressBody(
  proof: AttemptProof,
  fields: Pick<
    WorkerPreviewProgressRequest,
    | "phase"
    | "failureCode"
    | "failureDetail"
    | "logTail"
    | "port"
    | "step"
    | "device"
  >,
): WorkerPreviewProgressRequest {
  return {
    leaseToken: proof.leaseToken,
    fence: proof.fence,
    workerSessionId: proof.workerSessionId,
    workerSessionGeneration: proof.workerSessionGeneration,
    ...fields,
  };
}

export type ScreenshotHandler = (request: Request) => Promise<Response>;

export type ScreenshotServer = Readonly<{ port: number; close(): void }>;

export type ServeScreenshots = (
  handler: ScreenshotHandler,
) => Promise<ScreenshotServer>;

const NO_STORE = { "cache-control": "no-store" };

export const SCREEN_TOKEN_HEADER = "x-bakery-screen-token";

function screenshotHandler(
  token: string,
  capture: () => Promise<Uint8Array | null>,
): ScreenshotHandler {
  return async (request) => {
    if (
      request.method !== "GET" ||
      new URL(request.url).pathname !== "/screen.png" ||
      request.headers.get(SCREEN_TOKEN_HEADER) !== token
    ) return new Response(null, { status: 404 });
    const png = await capture().catch(() => null);
    if (png === null || png.byteLength === 0) {
      return new Response(null, { status: 503, headers: NO_STORE });
    }
    return new Response(new Uint8Array(png), {
      status: 200,
      headers: { ...NO_STORE, "content-type": "image/png" },
    });
  };
}

export const serveOnLoopback: ServeScreenshots = (handler) => {
  const server = createServer((incoming, outgoing) => {
    const request = new Request(`http://127.0.0.1${incoming.url ?? "/"}`, {
      method: incoming.method,
    });
    handler(request).then(async (response) => {
      outgoing.writeHead(
        response.status,
        Object.fromEntries(response.headers),
      ).end(new Uint8Array(await response.arrayBuffer()));
    }, () => {
      outgoing.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => server.close(),
      });
    });
  });
};

export async function runSimulator(
  assignment: JobAssignment,
  proof: AttemptProof,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: SimulatorOptions,
): Promise<ExecutionOutcome> {
  const limits = { ...SIMULATOR_LIMITS, ...options.limits };
  const attemptId = assignment.attemptId;
  const log = new Tail(limits.logTailChars, options.redactionSecrets ?? []);
  const setup = options.setup();
  let device = deviceLabel(setup.avd ?? "Android");

  const report = async (
    fields: Pick<
      WorkerPreviewProgressRequest,
      "phase" | "failureCode" | "failureDetail" | "step"
    >,
  ): Promise<"recorded" | "stopped"> => {
    try {
      const answer = await options.client.reportPreviewProgress(
        attemptId,
        progressBody(proof, {
          ...fields,
          logTail: log.text(),
          port: null,
          device,
        }),
        crypto.randomUUID(),
      );
      return answer.value.status;
    } catch {
      return "recorded";
    }
  };
  const fail = async (
    code: SimulatorFailureCode,
    detail: string,
  ): Promise<ExecutionOutcome> => {
    await report({
      phase: "failed",
      failureCode: code,
      failureDetail: detail,
      step: null,
    });
    return harnessFault(
      `SIMULATOR_${code.toUpperCase()}`,
      detail,
      422,
      false,
      FAILURE_TITLE,
    );
  };

  if (setup.state !== "ready") {
    return await fail(setup.state, SETUP_DETAIL[setup.state]);
  }
  const { emulator, adb, avd, avdHome, sdkRoot } = setup;
  if (
    emulator === null || adb === null || avd === null ||
    options.stateDir === undefined
  ) {
    return await fail(
      "emulator_missing",
      "The Android emulator is not set up on this machine.",
    );
  }
  const home = join(options.stateDir, "simulator-homes", attemptId);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const environment = {
    HOME: home,
    ANDROID_AVD_HOME: avdHome,
    ...(sdkRoot ? { ANDROID_SDK_ROOT: sdkRoot } : {}),
    NO_COLOR: "1",
  };
  const adbRun = (args: readonly string[], maxBytes = 4096) =>
    runTool(adb, ["-s", SERIAL, ...args], environment, home, limits, maxBytes);

  const kills = new HarnessKillTracker();
  let teardown: Promise<HarnessGroupTeardown> | undefined;
  let stopEmulator: (() => Promise<HarnessGroupTeardown>) | undefined;
  let server: ScreenshotServer | undefined;
  let releaseConnect: (() => void) | undefined;
  let tunnel:
    | Awaited<ReturnType<PreviewClient["openPreviewTunnel"]>>
    | undefined;
  try {
    const child = await spawnHarnessProcess({
      executable: emulator,
      args: [
        "-avd",
        avd,
        "-port",
        String(ANDROID_CONSOLE_PORT),
        "-no-window",
        "-no-audio",
        "-no-snapshot",
        "-no-boot-anim",
        "-read-only",
        "-gpu",
        "swiftshader_indirect",
      ],
      cwd: home,
      environment,
    });
    await child.stdin.close().catch(() => undefined);
    let exited = false;
    const exitedPromise = child.status.then(
      () => {
        exited = true;
        kills.markExited();
      },
      () => {
        exited = true;
        kills.markExited();
      },
    );
    const pumps = Promise.allSettled([
      pumpHarnessOutput(child.stdout, "stdout", output, kills.cutLiveLeader, (
        _channel,
        chunk,
      ) => log.push(chunk)),
      pumpHarnessOutput(child.stderr, "stderr", output, kills.cutLiveLeader, (
        _channel,
        chunk,
      ) => log.push(chunk)),
    ]);
    stopEmulator = async () => {
      kills.markKilled();
      teardown ??= killHarnessProcessGroup(child);
      const closed = await teardown;
      await Promise.race([
        Promise.allSettled([exitedPromise, pumps]),
        sleep(limits.teardownWaitMs, new AbortController().signal),
      ]);
      return closed;
    };
    const canceled = async (): Promise<ExecutionOutcome> =>
      harnessCanceledOutcome(await stopEmulator!());
    const stoppedByPerson = async (): Promise<ExecutionOutcome> => {
      await stopEmulator!();
      return { status: "completed", result: { reason: "stopped" } };
    };
    const failAndStop = async (
      code: SimulatorFailureCode,
      detail: string,
    ): Promise<ExecutionOutcome> => {
      const outcome = await fail(code, detail);
      await stopEmulator!();
      return outcome;
    };

    await report({
      phase: "starting",
      failureCode: null,
      failureDetail: null,
      step: "boot",
    });
    const deadline = Date.now() + limits.bootTimeoutMs;
    let nextReport = Date.now() + limits.progressMs;
    let booted = false;
    while (!booted) {
      if (signal.aborted) return await canceled();
      if (exited) {
        return await failAndStop(
          "emulator_exited",
          "The emulator stopped before it finished starting.",
        );
      }
      const probe = await adbRun(["shell", "getprop", "sys.boot_completed"]);
      booted = probe.code === 0 &&
        new TextDecoder().decode(probe.stdout).trim() === "1";
      if (booted) break;
      if (Date.now() >= deadline) {
        return await failAndStop(
          "boot_timeout",
          `The emulator did not finish starting in ${
            Math.round(limits.bootTimeoutMs / 1000)
          } seconds.`,
        );
      }
      if (Date.now() >= nextReport) {
        nextReport = Date.now() + limits.progressMs;
        const answer = await report({
          phase: "starting",
          failureCode: null,
          failureDetail: null,
          step: "boot",
        });
        if (answer === "stopped") return await stoppedByPerson();
      }
      await sleep(limits.pollMs, signal);
    }

    const [model, release] = await Promise.all([
      adbRun(["shell", "getprop", "ro.product.model"]),
      adbRun(["shell", "getprop", "ro.build.version.release"]),
    ]);
    const modelName = new TextDecoder().decode(model.stdout).trim();
    const releaseName = new TextDecoder().decode(release.stdout).trim();
    if (modelName !== "") {
      device = (releaseName === ""
        ? modelName
        : `${modelName} · Android ${releaseName}`).slice(0, 100);
    }
    for (const step of ["install", "open"] as const satisfies SimulatorStep[]) {
      const answer = await report({
        phase: "starting",
        failureCode: null,
        failureDetail: null,
        step,
      });
      if (answer === "stopped") return await stoppedByPerson();
    }

    const screenToken = randomBytes(32).toString("hex");
    const releaseListen = options.loopback?.permitListen();
    let served: ScreenshotServer;
    try {
      served = await (options.serve ?? serveOnLoopback)(
        screenshotHandler(screenToken, async () => {
          const shot = await adbRun(
            ["exec-out", "screencap", "-p"],
            limits.screenshotMaxBytes,
          );
          return shot.code === 0 ? shot.stdout : null;
        }),
      );
    } finally {
      releaseListen?.();
    }
    server = served;
    releaseConnect = options.loopback?.permitConnect(served.port);
    try {
      tunnel = await options.client.openPreviewTunnel(
        attemptId,
        proof,
        served.port,
        { [SCREEN_TOKEN_HEADER]: screenToken },
      );
    } catch {
      return await failAndStop(
        "tunnel_failed",
        "Bakery could not open the connection to this machine.",
      );
    }
    try {
      await options.client.registerPreview(
        attemptId,
        {
          leaseToken: proof.leaseToken,
          fence: proof.fence,
          workerSessionId: proof.workerSessionId,
          workerSessionGeneration: proof.workerSessionGeneration,
          routeKey: routeKeyOf(attemptId),
          upstreamPort: served.port,
          headSha: NO_APP_REVISION,
        },
        crypto.randomUUID(),
        signal,
      );
    } catch {
      return signal.aborted ? await canceled() : await failAndStop(
        "register_failed",
        "Bakery could not register the running emulator.",
      );
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = await Promise.race([
      new Promise<"aborted">((resolve) => {
        if (signal.aborted) resolve("aborted");
        signal.addEventListener("abort", () => resolve("aborted"), {
          once: true,
        });
      }),
      exitedPromise.then(() => "exited" as const),
      tunnel.closed.then(() => "tunnel_closed" as const),
      new Promise<"time_limit">((resolve) => {
        timer = setTimeout(() => resolve("time_limit"), limits.lifetimeMs);
      }),
    ]);
    clearTimeout(timer);
    if (ended === "aborted") return await canceled();
    if (ended === "time_limit") {
      await stopEmulator();
      return { status: "completed", result: { reason: "time_limit" } };
    }
    if (ended === "exited") {
      return await failAndStop(
        "emulator_exited",
        "The emulator stopped while it was running.",
      );
    }
    return await failAndStop(
      "tunnel_failed",
      "The connection to the emulator dropped.",
    );
  } finally {
    tunnel?.close();
    server?.close();
    releaseConnect?.();
    await stopEmulator?.();
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}
