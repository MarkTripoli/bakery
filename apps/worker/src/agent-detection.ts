import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ACP_KNOWN_AGENTS,
  type AcpKnownAgent,
  acpKnownAgent,
  agentComponentKey,
  type AgentDetectionTrigger,
  type AgentFeatures,
  type AgentSignInState,
  type AgentSource,
  agentVersionFrom,
  type CodingAgentKey,
  isCodingAgentKey,
  type MachineAgentKey,
  readAcpRegistryAgent,
  UNREADABLE_AGENT_VERSION,
} from "@bakery/contracts/coding-agents";
import { type AcpHandshake, runAcpHandshake } from "./acp-handshake.ts";
import { installedPath } from "./config.ts";
import { jobHarnessOf } from "./harness-dispatch.ts";
import {
  type HarnessChildEnvironment,
  probeHarnessCommand,
} from "./harness-common.ts";
import type { WorkerInventoryComponent } from "./types.ts";

export const AGENT_DETECTION_INTERVAL_MS = 60_000;
export const AGENT_DETECTION_JITTER_MS = 5_000;
export const AGENT_PROBE_TIMEOUT_MS = 5_000;
const AGENT_DETECTION_ADAPTER_VERSION = "agent-detection-1";
const VERSION_ARGS: readonly string[] = Object.freeze(["--version"]);
const PROGRAM_NOT_RUNNABLE_EXIT_CODES: ReadonlySet<number> = new Set([
  126,
  127,
]);

export const SIGN_IN_STATUS_ARGS: Readonly<
  Record<CodingAgentKey, readonly string[] | null>
> = Object.freeze({
  claude_code: Object.freeze(["auth", "status"]),
  codex: Object.freeze(["login", "status"]),
  pi: null,
});

export const REAL_SIGN_IN_CHECK_INTERVAL_MS = 5 * 60_000;
export const HARNESS_PROBE_INTERVAL_MS = 10 * 60_000;
const PROBED_AGENT_KEYS: ReadonlySet<CodingAgentKey> = new Set([
  "claude_code",
]);
const REAL_SIGN_IN_CHECK_TIMEOUT_MS = 90_000;
export const REAL_SIGN_IN_CHECK_ARGS: readonly string[] = Object.freeze([
  "-p",
  "Reply with OK.",
  "--output-format",
  "json",
]);

const SIGN_IN_BY_EXIT_CODE: ReadonlyMap<number, AgentSignInState> = new Map<
  number,
  AgentSignInState
>([
  [0, "signed_in"],
  [1, "signed_out"],
]);

export type CredentialFingerprint = (
  agentKey: CodingAgentKey,
) => string | null;

export function claudeCredentialFingerprint(directory: string): string | null {
  try {
    const stat = statSync(join(directory, ".credentials.json"));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function realSignInPassed(result: AgentProgramResult): boolean {
  return result.kind === "exited" && result.code === 0 &&
    !/"is_error"\s*:\s*true/.test(result.lastLine ?? "");
}

function runRealSignInCheck(
  target: AgentProbeTarget,
  args: readonly string[],
  keepFirstLine: boolean,
  signal: AbortSignal,
): Promise<AgentProgramResult> {
  return runAgentProgram(
    target,
    args,
    keepFirstLine,
    signal,
    REAL_SIGN_IN_CHECK_TIMEOUT_MS,
    true,
  );
}

type RejectedCredential = { fingerprint: string | null; checkedAt: number };

type HarnessProbe = { state: AgentSignInState; checkedAt: number };

function probeStateFrom(
  results: readonly AgentProgramResult[],
): AgentSignInState {
  if (results.some(realSignInPassed)) return "signed_in";
  return results.length > 0 &&
      results.every((result) => result.kind === "exited")
    ? "signed_out"
    : "unknown";
}

export type AgentProbeTarget = Readonly<{
  agentKey: MachineAgentKey;
  executable: string;
  cwd: string;
  environment: HarnessChildEnvironment;
}>;

export type AgentProgramResult =
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "timed_out" }>
  | Readonly<{
    kind: "exited";
    code: number;
    firstLine: string | null;
    lastLine?: string | null;
  }>;

export type AgentProgramRunner = (
  target: AgentProbeTarget,
  args: readonly string[],
  keepFirstLine: boolean,
  signal: AbortSignal,
) => Promise<AgentProgramResult>;

export type PlacementSignInTargets = (
  agentKey: CodingAgentKey,
) => readonly AgentProbeTarget[] | null;

export type AcpAgentLocations = Readonly<{
  home: string;
  probeDirectory?: string;
  findProgram: (program: string) => string | undefined;
}>;

export function emptyAcpProbeDirectory(stateDir: string): string {
  const directory = join(stateDir, "acp-probe");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export type ClaudeLoginProbe = (
  folder: string,
) => Promise<"fresh" | "stale" | "refused">;

type SignInPlan =
  | Readonly<{ signIn: AgentSignInState }>
  | Readonly<{ targets: readonly AgentProbeTarget[] | null }>;

function claudeFolderOf(target: AgentProbeTarget): string {
  const environment: Readonly<Record<string, string | undefined>> =
    target.environment;
  return environment.CLAUDE_CONFIG_DIR ??
    join(environment.HOME ?? target.cwd, ".claude");
}

export type AgentDetectorOptions = {
  claudeLogin?: ClaudeLoginProbe;
  targets: readonly AgentProbeTarget[];
  placementTargets?: PlacementSignInTargets;
  credentialFingerprint?: CredentialFingerprint;
  realSignInRun?: AgentProgramRunner;
  isBusy?: () => boolean;
  acpAgents?: readonly AcpKnownAgent[];
  acpLocations?: AcpAgentLocations;
  handshake?: AcpHandshake;
  run?: AgentProgramRunner;
  remoteLogin?: RemoteLoginProbe;
  now?: () => Date;
  monotonicNow?: () => number;
  random?: () => number;
};

export type RemoteLoginProbe = (
  target: AgentProbeTarget,
) => Promise<"browser" | "device" | "none">;

type DetectedAgent = Readonly<{
  agentKey: MachineAgentKey;
  remoteLogin: "browser" | "device" | "none";
  source: AgentSource;
  features: AgentFeatures | null;
  version: string;
  signIn: AgentSignInState;
  trigger: AgentDetectionTrigger;
  observedAt: string;
}>;

export type AgentHomeLocations = Readonly<{
  home: string | undefined;
  claudeConfigDir?: string;
  codexHome?: string;
  piAgentDir?: string;
}>;

function agentEnvironment(
  agentKey: CodingAgentKey,
  home: string,
  locations: AgentHomeLocations,
): HarnessChildEnvironment {
  if (agentKey === "claude_code") {
    const own = locations.claudeConfigDir;
    return own === undefined || own === join(home, ".claude")
      ? { HOME: home }
      : { HOME: home, CLAUDE_CONFIG_DIR: own };
  }
  if (agentKey === "codex") {
    return {
      HOME: home,
      CODEX_HOME: locations.codexHome ?? join(home, ".codex"),
    };
  }
  return locations.piAgentDir === undefined
    ? { HOME: home }
    : { HOME: home, PI_CODING_AGENT_DIR: locations.piAgentDir };
}

export function programOnPath(program: string): string | undefined {
  return installedPath(process.env.PATH, program);
}

export function agentProbeTargets(
  harnesses: readonly Readonly<
    { name: string; executable: string; repository: string }
  >[],
  locations: AgentHomeLocations,
): AgentProbeTarget[] {
  return harnesses.flatMap((harness) => {
    const agentKey = jobHarnessOf(harness.name);
    if (agentKey === undefined || !isCodingAgentKey(agentKey)) return [];
    const home = locations.home ?? harness.repository;
    return [{
      agentKey,
      executable: harness.executable,
      cwd: home,
      environment: agentEnvironment(agentKey, home, locations),
    }];
  });
}

export async function runAgentProgram(
  target: AgentProbeTarget,
  args: readonly string[],
  keepFirstLine: boolean,
  signal: AbortSignal = new AbortController().signal,
  timeoutMs = AGENT_PROBE_TIMEOUT_MS,
  keepLastLine = false,
): Promise<AgentProgramResult> {
  let probe;
  try {
    probe = await probeHarnessCommand({
      executable: target.executable,
      args,
      cwd: target.cwd,
      environment: target.environment,
      signal,
      waitMs: timeoutMs,
      keepFirstLine,
      keepLastLine,
    });
  } catch {
    return { kind: "missing" };
  }
  if (probe.timedOut) return { kind: "timed_out" };
  if (probe.code === null || PROGRAM_NOT_RUNNABLE_EXIT_CODES.has(probe.code)) {
    return { kind: "missing" };
  }
  return {
    kind: "exited",
    code: probe.code,
    firstLine: keepFirstLine ? probe.firstLine ?? null : null,
    ...(keepLastLine ? { lastLine: probe.lastLine ?? null } : {}),
  };
}

function readVersion(result: AgentProgramResult): string {
  if (result.kind !== "exited" || result.code !== 0) {
    return UNREADABLE_AGENT_VERSION;
  }
  return (result.firstLine === null
    ? null
    : agentVersionFrom(result.firstLine)) ??
    UNREADABLE_AGENT_VERSION;
}

function signInFrom(result: AgentProgramResult): AgentSignInState {
  return result.kind === "exited"
    ? SIGN_IN_BY_EXIT_CODE.get(result.code) ?? "unknown"
    : "unknown";
}

export type RegistryAgentOffer = Readonly<{
  agentKey: string;
  displayName: string;
  program: string;
  launchArgs: readonly string[];
}>;

const REGISTRY_AGENT_LIMIT = 64;
const REGISTRY_VERSION_ARGS: readonly string[] = Object.freeze(["--version"]);
const REGISTRY_MINIMUM_VERSION = "0.0.0";
const REGISTRY_FEATURES: AgentFeatures = Object.freeze({
  steering: null,
  toolGateway: null,
  usage: null,
});

export class AgentDetector {
  readonly #targets: readonly AgentProbeTarget[];
  readonly #run: AgentProgramRunner;
  readonly #placementTargets: PlacementSignInTargets;
  readonly #credentialFingerprint: CredentialFingerprint;
  readonly #claudeLogin: ClaudeLoginProbe | undefined;
  readonly #realSignInRun: AgentProgramRunner;
  readonly #rejected = new Map<CodingAgentKey, RejectedCredential>();
  readonly #probes = new Map<CodingAgentKey, HarnessProbe>();
  readonly #isBusy: () => boolean;
  readonly #now: () => Date;
  readonly #monotonicNow: () => number;
  readonly #random: () => number;
  readonly #acpAgents: readonly AcpKnownAgent[];
  readonly #acpLocations: AcpAgentLocations | undefined;
  readonly #handshake: AcpHandshake;
  readonly #remoteLogin: RemoteLoginProbe;
  #registryAgents: readonly AcpKnownAgent[] = [];
  #detected: readonly DetectedAgent[] = [];
  #tail: Promise<void> = Promise.resolve();
  #firstRun: Promise<void> | null = null;
  #runsUnderWay = 0;
  #nextDueAtMs: number | null = null;
  readonly #stopped = new AbortController();

  constructor(options: AgentDetectorOptions) {
    this.#targets = options.targets;
    this.#run = options.run ?? runAgentProgram;
    this.#placementTargets = options.placementTargets ?? (() => null);
    this.#credentialFingerprint = options.credentialFingerprint ?? (() => null);
    this.#claudeLogin = options.claudeLogin;
    this.#realSignInRun = options.realSignInRun ?? runRealSignInCheck;
    this.#isBusy = options.isBusy ?? (() => false);
    this.#now = options.now ?? (() => new Date());
    this.#monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.#random = options.random ?? Math.random;
    this.#acpAgents = options.acpAgents ?? ACP_KNOWN_AGENTS;
    this.#acpLocations = options.acpLocations;
    this.#handshake = options.handshake ?? runAcpHandshake;
    this.#remoteLogin = options.remoteLogin ?? (() => Promise.resolve("none"));
  }

  markCredentialReplaced(agentKey: CodingAgentKey): void {
    this.#rejected.delete(agentKey);
    this.#probes.delete(agentKey);
  }

  detect(trigger: AgentDetectionTrigger): Promise<void> {
    if (this.#stopped.signal.aborted) return Promise.resolve();
    this.#runsUnderWay += 1;
    const run = this.#tail.then(() => this.#detectAll(trigger)).finally(() => {
      this.#runsUnderWay -= 1;
    });
    this.#tail = run.catch(() => undefined);
    this.#firstRun ??= this.#tail;
    return run;
  }

  firstDetection(): Promise<void> {
    return this.#firstRun ?? Promise.resolve();
  }

  detectWhenDue(): Promise<void> | null {
    if (this.#runsUnderWay > 0 || this.#stopped.signal.aborted) return null;
    if (this.#nextDueAtMs === null) return this.detect("start");
    if (this.#monotonicNow() < this.#nextDueAtMs) return null;
    return this.detect("schedule");
  }

  setRegistryAgents(agents: readonly RegistryAgentOffer[]): void {
    this.#registryAgents = agents
      .slice(0, REGISTRY_AGENT_LIMIT)
      .flatMap((offer) => {
        const agent = readAcpRegistryAgent(offer);
        return agent === null || acpKnownAgent(agent.agentKey) !== undefined
          ? []
          : [agent];
      })
      .map((agent) => ({
        ...agent,
        versionArgs: REGISTRY_VERSION_ARGS,
        minimumVersion: REGISTRY_MINIMUM_VERSION,
        features: REGISTRY_FEATURES,
      }));
  }

  markCredentialRejected(agentKey: CodingAgentKey): void {
    this.#rejected.set(agentKey, {
      fingerprint: this.#credentialFingerprint(agentKey),
      checkedAt: this.#monotonicNow(),
    });
  }

  async #credentialStillRejected(
    target: AgentProbeTarget,
    agentKey: CodingAgentKey,
    placements: readonly AgentProbeTarget[] | null,
  ): Promise<boolean> {
    const rejected = this.#rejected.get(agentKey);
    if (rejected === undefined) return false;
    if (this.#credentialFingerprint(agentKey) !== rejected.fingerprint) {
      this.#rejected.delete(agentKey);
      return false;
    }
    const now = this.#monotonicNow();
    if (now - rejected.checkedAt < REAL_SIGN_IN_CHECK_INTERVAL_MS) return true;
    if (this.#isBusy()) return true;
    rejected.checkedAt = now;
    if (await this.#realSignInPasses(target, placements)) {
      this.#rejected.delete(agentKey);
      this.#probes.set(agentKey, { state: "signed_in", checkedAt: now });
      return false;
    }
    return true;
  }

  async #realSignInResults(
    target: AgentProbeTarget,
    placements: readonly AgentProbeTarget[] | null,
  ): Promise<AgentProgramResult[]> {
    return await Promise.all(
      (placements ?? [target]).map((candidate) =>
        this.#realSignInRun(
          candidate,
          REAL_SIGN_IN_CHECK_ARGS,
          false,
          this.#stopped.signal,
        )
      ),
    );
  }

  async #realSignInPasses(
    target: AgentProbeTarget,
    placements: readonly AgentProbeTarget[] | null,
  ): Promise<boolean> {
    return (await this.#realSignInResults(target, placements)).some(
      realSignInPassed,
    );
  }

  async #probeSignedIn(
    target: AgentProbeTarget,
    agentKey: CodingAgentKey,
    placements: readonly AgentProbeTarget[] | null,
  ): Promise<AgentSignInState> {
    const last = this.#probes.get(agentKey);
    if (this.#isBusy()) return last?.state ?? "signed_in";
    const now = this.#monotonicNow();
    if (
      last !== undefined && now - last.checkedAt < HARNESS_PROBE_INTERVAL_MS
    ) {
      return last.state;
    }
    const results = await this.#realSignInResults(target, placements);
    if (results.every((result) => result.kind === "missing")) {
      return "signed_in";
    }
    const state = probeStateFrom(results);
    if (state === "signed_out") {
      this.#probes.delete(agentKey);
      this.markCredentialRejected(agentKey);
      return state;
    }
    this.#probes.set(agentKey, { state, checkedAt: now });
    return state;
  }

  async #statusSignIn(
    target: AgentProbeTarget,
    args: readonly string[],
    placements: readonly AgentProbeTarget[] | null,
  ): Promise<AgentSignInState> {
    if (placements === null) {
      return signInFrom(
        await this.#run(target, args, false, this.#stopped.signal),
      );
    }
    const states = await Promise.all(
      placements.map(async (placement) =>
        signInFrom(
          await this.#run(placement, args, false, this.#stopped.signal),
        )
      ),
    );
    if (states.includes("signed_in")) return "signed_in";
    return states.includes("unknown") ? "unknown" : "signed_out";
  }

  async stop(): Promise<void> {
    this.#stopped.abort();
    await this.#tail;
  }

  inventoryComponents(): WorkerInventoryComponent[] {
    return this.#detected.map((agent) => ({
      componentKey: agentComponentKey(agent.agentKey),
      kind: "harness",
      actualVersion: agent.version,
      installOwner: "external",
      adapterVersion: AGENT_DETECTION_ADAPTER_VERSION,
      observedAt: agent.observedAt,
      capabilities: [],
      maintenanceSupport: {
        remoteLogin: agent.remoteLogin,
        verbs: isCodingAgentKey(agent.agentKey) ? ["update_component"] : [],
      },
      agentKey: agent.agentKey,
      signIn: agent.signIn,
      detectionTrigger: agent.trigger,
      source: agent.source,
      ...(agent.features === null ? {} : {
        featureSteering: agent.features.steering,
        featureToolGateway: agent.features.toolGateway,
        featureUsage: agent.features.usage,
      }),
    }));
  }

  async #detectAll(trigger: AgentDetectionTrigger): Promise<void> {
    const observedAt = this.#now().toISOString();
    const found = await Promise.all([
      ...this.#targets.map((target) =>
        this.#detectOne(target, trigger, observedAt).catch(() => null)
      ),
      ...this.#acpAgents.map((agent) =>
        this.#detectAcp(agent, "acp_known", trigger, observedAt).catch(() =>
          null
        )
      ),
      ...this.#registryAgents.map((agent) =>
        this.#detectAcp(agent, "acp_registry", trigger, observedAt).catch(
          () => null,
        )
      ),
    ]);
    if (this.#stopped.signal.aborted) return;
    this.#detected = found.filter((agent): agent is DetectedAgent =>
      agent !== null
    );
    this.#nextDueAtMs = this.#monotonicNow() + AGENT_DETECTION_INTERVAL_MS +
      Math.floor(this.#random() * AGENT_DETECTION_JITTER_MS);
  }

  async #detectOne(
    target: AgentProbeTarget,
    trigger: AgentDetectionTrigger,
    observedAt: string,
  ): Promise<DetectedAgent | null> {
    const version = await this.#run(
      target,
      VERSION_ARGS,
      true,
      this.#stopped.signal,
    );
    if (version.kind === "missing") return null;
    return {
      agentKey: target.agentKey,
      source: "builtin",
      features: null,
      version: readVersion(version),
      signIn: await this.#signIn(target),
      remoteLogin: await this.#remoteLogin(target).catch(() => "none" as const),
      trigger,
      observedAt,
    };
  }

  async #detectAcp(
    agent: AcpKnownAgent,
    source: "acp_known" | "acp_registry",
    trigger: AgentDetectionTrigger,
    observedAt: string,
  ): Promise<DetectedAgent | null> {
    const locations = this.#acpLocations;
    if (locations === undefined) return null;
    const cwd = source === "acp_registry"
      ? locations.probeDirectory
      : locations.home;
    if (cwd === undefined) return null;
    if (
      source === "acp_registry" &&
      readAcpRegistryAgent({ ...agent, displayName: agent.agentKey }) === null
    ) return null;
    const executable = locations.findProgram(agent.program);
    if (executable === undefined) return null;
    const target: AgentProbeTarget = {
      agentKey: agent.agentKey,
      executable,
      cwd,
      environment: { HOME: locations.home },
    };
    const version = await this.#run(
      target,
      agent.versionArgs,
      true,
      this.#stopped.signal,
    );
    if (version.kind === "missing") return null;
    const answered = await this.#handshake(
      target,
      agent.launchArgs,
      this.#stopped.signal,
    );
    if (!answered) return null;
    return {
      agentKey: agent.agentKey,
      source,
      features: agent.features,
      version: readVersion(version),
      signIn: "unknown",
      remoteLogin: "none",
      trigger,
      observedAt,
    };
  }

  async #signIn(target: AgentProbeTarget): Promise<AgentSignInState> {
    if (!isCodingAgentKey(target.agentKey)) return "unknown";
    const args = SIGN_IN_STATUS_ARGS[target.agentKey];
    if (args === null) return "unknown";
    const plan = await this.#signInPlan(target, target.agentKey);
    if ("signIn" in plan) return plan.signIn;
    const { targets } = plan;
    if (
      await this.#credentialStillRejected(target, target.agentKey, targets)
    ) return "signed_out";
    const status = await this.#statusSignIn(target, args, targets);
    if (status !== "signed_in" || !PROBED_AGENT_KEYS.has(target.agentKey)) {
      return status;
    }
    return await this.#probeSignedIn(target, target.agentKey, targets);
  }

  async #signInPlan(
    target: AgentProbeTarget,
    agentKey: CodingAgentKey,
  ): Promise<SignInPlan> {
    const placements = this.#placementTargets(agentKey);
    const probe = this.#claudeLogin;
    const candidates = placements ?? [target];
    if (
      agentKey !== "claude_code" || probe === undefined ||
      candidates.length === 0
    ) return { targets: placements };
    const states = await Promise.all(
      candidates.map((candidate) => probe(claudeFolderOf(candidate))),
    );
    const usable = candidates.filter((_, index) => states[index] === "fresh");
    if (usable.length > 0) {
      return { targets: placements === null ? null : usable };
    }
    if (states.every((state) => state === "refused")) {
      return { signIn: "signed_out" };
    }
    const last = this.#detected.find((agent) => agent.agentKey === agentKey);
    return { signIn: last?.signIn ?? "unknown" };
  }
}
