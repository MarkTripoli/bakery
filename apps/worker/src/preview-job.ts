import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type AttemptProof, attemptProofOf } from "./client.ts";
import type { ExecutionOutcome, WorkerExecutor } from "./executor.ts";
import { withWritableCheckout } from "./freeform-checkout.ts";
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
  acceptsConnections,
  listeningPortsOfSession,
  portsNamedInLog,
} from "./preview-port.ts";
import type { OpenPreviewTunnel } from "./preview-tunnel.ts";
import { runSimulator, type SimulatorOptions } from "./simulator-job.ts";
import {
  type HarnessGroupTeardown,
  killHarnessProcessGroup,
} from "./process-group.ts";
import { NativeExecutorError } from "./executor.ts";
import type {
  JobAssignment,
  WorkerPreviewProgressRequest,
  WorkerPreviewRequest,
  WorkerPreviewProgressResult,
} from "./types.ts";

export const PREVIEW_RUN_ACTION = "preview.run";

export const PREVIEW_LIMITS = Object.freeze({
  portSearchMs: 60_000,
  lifetimeMs: 4 * 60 * 60 * 1000,
  pollMs: 500,
  progressMs: 2000,
  logTailChars: 8192,
  teardownWaitMs: 5000,
});

export type PreviewLimits = {
  -readonly [Key in keyof typeof PREVIEW_LIMITS]: number;
};

export type PreviewFailureCode =
  | "checkout_failed"
  | "port_not_found"
  | "command_exited"
  | "tunnel_failed"
  | "register_failed";

export type PreviewClient = {
  reportPreviewProgress(
    attemptId: string,
    body: WorkerPreviewProgressRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<{ readonly value: WorkerPreviewProgressResult }>;
  registerPreview(
    attemptId: string,
    body: WorkerPreviewRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<void>;
  openPreviewTunnel(
    attemptId: string,
    proof: AttemptProof,
    port: number,
    upstreamHeaders?: Readonly<Record<string, string>>,
  ): Promise<OpenPreviewTunnel>;
};

export type PreviewExecutorOptions = {
  readonly repository: () => Promise<string>;
  readonly stateDir: string | undefined;
  readonly client: PreviewClient;
  readonly redactionSecrets?: readonly string[];
  readonly limits?: Partial<PreviewLimits>;
  readonly findPorts?: (session: number) => Promise<number[]>;
  readonly acceptsConnections?: (port: number) => Promise<boolean>;
  readonly loopback?: LoopbackGrants;
  readonly commandShell?: string;
  readonly simulator?: Omit<
    SimulatorOptions,
    "client" | "stateDir" | "redactionSecrets"
  >;
};

type PreviewInput = Readonly<{
  startId: string;
  revision: string;
  command: string;
  port: number | null;
  kind: "web" | "simulator";
}>;

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const FAILURE_TITLE = "The preview could not start";
const MIN_SECRET_LENGTH = 8;

function readInput(value: unknown): PreviewInput | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const { startId, revision, command, port, kind } = value as Record<
    string,
    unknown
  >;
  if (
    typeof startId !== "string" || typeof revision !== "string" ||
    typeof command !== "string" || command.trim() === ""
  ) return undefined;
  if (port !== null && port !== undefined && typeof port !== "number") {
    return undefined;
  }
  if (kind !== undefined && kind !== "web" && kind !== "simulator") {
    return undefined;
  }
  return {
    startId,
    revision,
    command,
    port: port ?? null,
    kind: kind ?? "web",
  };
}

function redactSecrets(value: string, secrets: readonly string[]): string {
  let redacted = value;
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET_LENGTH) {
      redacted = redacted.split(secret).join("[redacted]");
    }
  }
  return redacted;
}

class LogTail {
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
    const keep = this.#limit * 4;
    if (this.#text.length > keep) this.#text = this.#text.slice(-keep);
  }

  raw(): string {
    return this.#text;
  }

  text(): string {
    return redactSecrets(this.#text, this.#secrets).slice(-this.#limit);
  }
}

function routeKeyOf(attemptId: string): string {
  return `p${attemptId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 40);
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

type RunContext = Readonly<{
  assignment: JobAssignment;
  proof: AttemptProof;
  input: PreviewInput;
  workspace: string;
  stateDir: string;
  signal: AbortSignal;
  output: NativeOutputSink | undefined;
  options: PreviewExecutorOptions;
  limits: PreviewLimits;
}>;

function progressBody(
  proof: AttemptProof,
  fields: Pick<
    WorkerPreviewProgressRequest,
    "phase" | "failureCode" | "failureDetail" | "logTail" | "port"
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

async function runPreview(context: RunContext): Promise<ExecutionOutcome> {
  const {
    assignment,
    proof,
    input,
    workspace,
    stateDir,
    signal,
    options,
    limits,
  } = context;
  const attemptId = assignment.attemptId;
  const log = new LogTail(limits.logTailChars, options.redactionSecrets ?? []);
  const home = join(stateDir, "preview-homes", attemptId);
  await mkdir(home, { recursive: true, mode: 0o700 });
  let tunnel: OpenPreviewTunnel | undefined;
  let teardown: ReturnType<typeof killHarnessProcessGroup> | undefined;
  let stopCommand: (() => Promise<HarnessGroupTeardown>) | undefined;
  const kills = new HarnessKillTracker();
  const grants: Array<() => void> = [];
  try {
    const child = await spawnHarnessProcess({
      executable: options.commandShell ?? "/bin/sh",
      args: ["-c", input.command],
      cwd: workspace,
      environment: {
        HOME: home,
        BROWSER: "none",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...(input.port === null ? {} : { PORT: String(input.port) }),
      },
    });
    await child.stdin.close().catch(() => undefined);
    let exitCode: number | null | undefined;
    const exited = child.status.then(
      (status) => {
        exitCode = status.code;
        kills.markExited();
      },
      () => {
        exitCode = null;
        kills.markExited();
      },
    );
    const pumps = Promise.allSettled([
      pumpHarnessOutput(
        child.stdout,
        "stdout",
        context.output,
        kills.cutLiveLeader,
        (_channel, chunk) => log.push(chunk),
      ),
      pumpHarnessOutput(
        child.stderr,
        "stderr",
        context.output,
        kills.cutLiveLeader,
        (_channel, chunk) => log.push(chunk),
      ),
    ]);
    stopCommand = async () => {
      kills.markKilled();
      teardown ??= killHarnessProcessGroup(child);
      const closed = await teardown;
      await Promise.race([
        Promise.allSettled([exited, pumps]),
        sleep(limits.teardownWaitMs, new AbortController().signal),
      ]);
      return closed;
    };
    const report = async (
      fields: Pick<
        WorkerPreviewProgressRequest,
        "phase" | "failureCode" | "failureDetail" | "port"
      >,
    ): Promise<"recorded" | "stopped"> => {
      try {
        const answer = await options.client.reportPreviewProgress(
          attemptId,
          progressBody(proof, { ...fields, logTail: log.text() }),
          crypto.randomUUID(),
        );
        return answer.value.status;
      } catch {
        return "recorded";
      }
    };
    const fail = async (
      code: PreviewFailureCode,
      detail: string,
      port: number | null,
    ): Promise<ExecutionOutcome> => {
      await report({
        phase: "failed",
        failureCode: code,
        failureDetail: detail,
        port,
      });
      await stopCommand?.();
      return harnessFault(
        `PREVIEW_${code.toUpperCase()}`,
        detail,
        422,
        false,
        FAILURE_TITLE,
      );
    };
    const canceled = async (): Promise<ExecutionOutcome> =>
      harnessCanceledOutcome(await stopCommand!());
    const stoppedByPerson = async (): Promise<ExecutionOutcome> => {
      await stopCommand!();
      return { status: "completed", result: { reason: "stopped" } };
    };
    const exitDetail = () =>
      exitCode === null || exitCode === undefined
        ? "The command stopped before it was ready."
        : `The command exited with code ${exitCode}.`;

    const findPorts = options.findPorts ?? listeningPortsOfSession;
    const probe = options.acceptsConnections ?? acceptsConnections;
    const accepts = async (candidate: number): Promise<boolean> => {
      if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) {
        return false;
      }
      if (
        options.loopback !== undefined &&
        !(await findPorts(child.pid)).includes(candidate)
      ) {
        return false;
      }
      const release = options.loopback?.permitConnect(candidate);
      const reachable = await probe(candidate).catch(() => false);
      if (release === undefined) return reachable;
      if (reachable) grants.push(release);
      else release();
      return reachable;
    };
    const pickPort = async (): Promise<number | undefined> => {
      const candidates = input.port === null
        ? [...portsNamedInLog(log.raw()), ...await findPorts(child.pid)]
        : [input.port];
      for (const port of candidates) {
        if (await accepts(port)) return port;
      }
      return undefined;
    };

    const portSearchSeconds = Math.round(limits.portSearchMs / 1000);
    const deadline = Date.now() + limits.portSearchMs;
    let nextReport = 0;
    let port: number | undefined;
    await report({
      phase: "starting",
      failureCode: null,
      failureDetail: null,
      port: null,
    });
    while (port === undefined) {
      if (signal.aborted) return await canceled();
      if (exitCode !== undefined) {
        return await fail("command_exited", exitDetail(), null);
      }
      port = await pickPort();
      if (port !== undefined) break;
      if (Date.now() >= deadline) {
        return await fail(
          "port_not_found",
          input.port === null
            ? `The command did not open a port in ${portSearchSeconds} seconds.`
            : `Nothing answered on port ${input.port} in ${portSearchSeconds} seconds.`,
          null,
        );
      }
      const now = Date.now();
      if (now >= nextReport) {
        nextReport = now + limits.progressMs;
        const answer = await report({
          phase: "starting",
          failureCode: null,
          failureDetail: null,
          port: null,
        });
        if (answer === "stopped") return await stoppedByPerson();
      }
      await sleep(limits.pollMs, signal);
    }

    try {
      tunnel = await options.client.openPreviewTunnel(attemptId, proof, port);
    } catch {
      return await fail(
        "tunnel_failed",
        "Bakery could not open the preview connection to this machine.",
        port,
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
          upstreamPort: port,
          headSha: input.revision,
        },
        crypto.randomUUID(),
        signal,
      );
    } catch {
      return signal.aborted ? await canceled() : await fail(
        "register_failed",
        "Bakery could not register the running preview.",
        port,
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
      exited.then(() => "exited" as const),
      tunnel.closed.then(() => "tunnel_closed" as const),
      new Promise<"time_limit">((resolve) => {
        timer = setTimeout(() => resolve("time_limit"), limits.lifetimeMs);
      }),
    ]);
    clearTimeout(timer);
    if (ended === "aborted") return await canceled();
    if (ended === "time_limit") {
      await stopCommand!();
      return { status: "completed", result: { reason: "time_limit" } };
    }
    if (ended === "exited") {
      return await fail("command_exited", exitDetail(), port);
    }
    const answer = await report({
      phase: "starting",
      failureCode: null,
      failureDetail: null,
      port,
    });
    if (answer === "stopped") return await stoppedByPerson();
    return await fail(
      "tunnel_failed",
      "The preview connection to Bakery dropped.",
      port,
    );
  } finally {
    tunnel?.close();
    for (const release of grants.splice(0)) release();
    await stopCommand?.();
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function executePreview(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: PreviewExecutorOptions,
): Promise<ExecutionOutcome> {
  const input = readInput(assignment.input);
  const proof = attemptProofOf(assignment);
  if (input === undefined || proof === null) {
    return harnessFault(
      "PREVIEW_ASSIGNMENT_INVALID",
      "The preview job lacks its command, commit or lease proof; nothing started.",
      422,
      false,
      FAILURE_TITLE,
    );
  }
  const stateDir = options.stateDir;
  if (stateDir === undefined) {
    return harnessFault(
      "PREVIEW_STATE_DIR_MISSING",
      "This worker has no state folder, so the preview cannot start.",
      422,
      false,
      FAILURE_TITLE,
    );
  }
  if (input.kind === "simulator") {
    if (options.simulator === undefined) {
      return harnessFault(
        "SIMULATOR_NOT_AVAILABLE",
        "This machine is not set up to run the Android emulator.",
        422,
        false,
        "The Android emulator could not start",
      );
    }
    return await runSimulator(assignment, proof, signal, output, {
      ...options.simulator,
      ...(options.loopback === undefined ? {} : { loopback: options.loopback }),
      client: options.client,
      stateDir,
      redactionSecrets: options.redactionSecrets,
    });
  }
  const limits = { ...PREVIEW_LIMITS, ...options.limits };
  let started = false;
  const outcome = await withWritableCheckout(
    assignment,
    input.revision,
    { repository: options.repository, stateDir: options.stateDir },
    signal,
    (workspace) => {
      started = true;
      return runPreview({
        assignment,
        proof,
        input,
        workspace,
        stateDir,
        signal,
        output,
        options,
        limits,
      });
    },
  );
  if (!started && outcome.status === "failed") {
    const fault = outcome.fault as Record<string, unknown>;
    await options.client.reportPreviewProgress(
      assignment.attemptId,
      progressBody(proof, {
        phase: "failed",
        failureCode: "checkout_failed",
        failureDetail: typeof fault.detail === "string"
          ? redactSecrets(fault.detail, options.redactionSecrets ?? [])
            .slice(0, 500)
          : "The commit could not be checked out on this machine.",
        logTail: "",
        port: null,
      }),
      crypto.randomUUID(),
    ).catch(() => undefined);
  }
  return outcome;
}

export function createPreviewExecutor(
  inner: WorkerExecutor,
  options: PreviewExecutorOptions,
): WorkerExecutor {
  return {
    supportedActions: [
      ...new Set([...(inner.supportedActions ?? []), PREVIEW_RUN_ACTION]),
    ],
    capturesNativeOutput: inner.capturesNativeOutput ?? true,
    initialize: inner.initialize?.bind(inner),
    readinessChecks: inner.readinessChecks?.bind(inner),
    control: inner.control?.bind(inner),
    credentialRedactionSecrets: inner.credentialRedactionSecrets?.bind(inner),
    attemptEnded: inner.attemptEnded?.bind(inner),
    execute(assignment, signal, output, preparedSkills) {
      if (assignment.action !== PREVIEW_RUN_ACTION) {
        return inner.execute(assignment, signal, output, preparedSkills);
      }
      if (
        assignment.skillRefs.length > 0 ||
        (preparedSkills?.roots.length ?? 0) > 0
      ) {
        throw new NativeExecutorError(
          "PREPARED_SKILL_ROOTS_UNSUPPORTED:preview.run",
        );
      }
      return executePreview(assignment, signal, output, options);
    },
  };
}
