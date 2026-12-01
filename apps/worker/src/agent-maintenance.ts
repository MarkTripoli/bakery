import { createHash } from "node:crypto";
import {
  agentComponentKey,
  agentVersionFrom,
  agentVersionIsNewer,
  agentVersionSupport,
  type CodingAgentKey,
  readableAgentVersion,
} from "@bakery/contracts/coding-agents";
import {
  type AgentProbeTarget,
  type AgentProgramResult,
  runAgentProgram,
} from "./agent-detection.ts";
import {
  type ComponentRelease,
  type MaintenanceComponentAdapter,
  MaintenanceStepError,
} from "./maintenance.ts";

export const AGENT_UPDATE_TIMEOUT_MS = 600_000;
const AGENT_VERSION_TIMEOUT_MS = 15_000;
const VERSION_ARGS: readonly string[] = Object.freeze(["--version"]);
const AGENT_STATE_FORMAT = 0;

export const AGENT_UPDATE_ARGS: Readonly<
  Record<CodingAgentKey, (version: string) => readonly string[]>
> = Object.freeze({
  claude_code: (version: string) => ["install", version],
  codex: () => ["update"],
  pi: () => ["update", "self"],
});

export type AgentCommandRunner = (
  target: AgentProbeTarget,
  args: readonly string[],
  timeoutMs: number,
) => Promise<AgentProgramResult>;

const runAgentCommand: AgentCommandRunner = (target, args, timeoutMs) =>
  runAgentProgram(target, args, true, undefined, timeoutMs, true);

export function agentVersionDigest(agentKey: string, version: string): string {
  return createHash("sha256").update(`${agentKey}@${version}`).digest("hex");
}

function exitDiagnostic(result: AgentProgramResult): string {
  if (result.kind === "missing") return "the agent's program was not found";
  if (result.kind === "timed_out") return "the updater did not finish in time";
  const line = result.lastLine ?? result.firstLine;
  return line === null ? `exit ${result.code}` : `exit ${result.code}: ${line}`;
}

export function createAgentUpdateAdapter(
  target: AgentProbeTarget & { agentKey: CodingAgentKey },
  run: AgentCommandRunner = runAgentCommand,
): MaintenanceComponentAdapter {
  const agentKey = target.agentKey;
  const digestOf = (version: string) => agentVersionDigest(agentKey, version);
  const installedVersion = async (): Promise<string | null> => {
    const result = await run(target, VERSION_ARGS, AGENT_VERSION_TIMEOUT_MS);
    if (result.kind !== "exited" || result.code !== 0) return null;
    return result.firstLine === null
      ? null
      : agentVersionFrom(result.firstLine);
  };
  const installed = async (): Promise<ComponentRelease | null> => {
    const version = await installedVersion();
    return version === null ? null : {
      digest: digestOf(version),
      version,
      stateFormat: AGENT_STATE_FORMAT,
    };
  };
  return {
    componentKey: agentComponentKey(agentKey),
    installOwner: "external",
    kind: "harness",
    updatesExternalInstall: true,
    versionDigest: digestOf,
    supports: (verb) => verb === "update_component",
    installed,
    verify: async () => {
      const version = await installedVersion();
      return version === null
        ? { ok: false, diagnostic: "the agent's version could not be read" }
        : { ok: true };
    },
    stage: async (wanted) => {
      if (wanted.version === null) {
        throw new MaintenanceStepError("target_missing");
      }
      if (readableAgentVersion(wanted.version) !== wanted.version) {
        throw new MaintenanceStepError("invalid_target_version");
      }
      const result = await run(
        target,
        AGENT_UPDATE_ARGS[agentKey](wanted.version),
        AGENT_UPDATE_TIMEOUT_MS,
      );
      if (result.kind !== "exited" || result.code !== 0) {
        throw new MaintenanceStepError("update_failed", exitDiagnostic(result));
      }
      const version = await installedVersion();
      if (
        version === null ||
        (version !== wanted.version &&
          !agentVersionIsNewer(version, wanted.version))
      ) {
        throw new MaintenanceStepError(
          "version_mismatch",
          `expected ${wanted.version}, found ${version ?? "no version"}`,
        );
      }
      return {
        digest: wanted.digest,
        version,
        stateFormat: AGENT_STATE_FORMAT,
      };
    },
    release: () => Promise.resolve(null),
    switchTo: () => Promise.resolve(),
    health: async () => {
      const version = await installedVersion();
      return version !== null &&
        agentVersionSupport(agentKey, version) === "supported";
    },
    stateFormat: () => Promise.resolve(AGENT_STATE_FORMAT),
    remove: () => Promise.reject(new MaintenanceStepError("unsupported")),
  };
}

export function agentUpdateAdapters(
  targets: readonly AgentProbeTarget[],
  run?: AgentCommandRunner,
): MaintenanceComponentAdapter[] {
  return targets.flatMap((target) =>
    target.agentKey in AGENT_UPDATE_ARGS
      ? [createAgentUpdateAdapter(
        target as AgentProbeTarget & { agentKey: CodingAgentKey },
        run,
      )]
      : []
  );
}
