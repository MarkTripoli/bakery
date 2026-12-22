import { WorkerRequestError } from "./client.ts";
import type { SupervisorState } from "./supervisor-state.ts";
import { stat } from "node:fs/promises";
import process from "node:process";
import { GIT_EXECUTABLE } from "./git-executable.ts";
import { machineChecks } from "./machine-checks.ts";
import type {
  WorkerInventoryCheck,
  WorkerInventoryComponent,
} from "./types.ts";

/**
 * Report refresh interval: half of the server's five-minute check expiry, so
 * a healthy host re-asserts its checks before they go stale while writing at
 * most one report per 150 s when nothing changes.
 */
export const READINESS_REFRESH_MS = 150_000;

const CAPABILITY_CHECK_PREFIX = "capability:";

export type ReadinessState = {
  /** Inventory revision from the latest non-replayed accepted heartbeat. */
  inventoryRevision: number | null;
  /** Inventory revision a report was last accepted for; null until then. */
  reportedRevision: number | null;
  /** Check id to status in the last accepted report. */
  reportedStatuses: Map<string, string> | null;
  /** Monotonic time of the last accepted report. */
  reportedAtMs: number | null;
  /** Latest local capability check results by capability name. */
  localCapabilityStatus: Map<string, string>;
};

export function createReadinessState(): ReadinessState {
  return {
    inventoryRevision: null,
    reportedRevision: null,
    reportedStatuses: null,
    reportedAtMs: null,
    localCapabilityStatus: new Map(),
  };
}

function capabilityOf(checkId: string): string | null {
  return checkId.startsWith(CAPABILITY_CHECK_PREFIX)
    ? checkId.slice(CAPABILITY_CHECK_PREFIX.length)
    : null;
}

function configuredCapabilityChecks(
  state: SupervisorState,
  checks: readonly WorkerInventoryCheck[],
): WorkerInventoryCheck[] {
  const configured = new Set(
    state.config.capabilities.map((capability) => capability.toLowerCase()),
  );
  return checks.filter((check) => {
    const capability = capabilityOf(check.checkId);
    return capability !== null && configured.has(capability.toLowerCase());
  });
}

function statusesOf(
  checks: readonly WorkerInventoryCheck[],
): Map<string, string> {
  return new Map(checks.map((check) => [check.checkId, check.status]));
}

const AGENT_REREPORT_MS = 900_000;

export function componentStatus(component: WorkerInventoryComponent): string {
  const release = `${component.actualDigest ?? ""}@${component.actualVersion}`;
  return component.agentKey === undefined
    ? release
    : `${release}|${component.signIn}|${component.detectionTrigger}|${
      Math.floor(Date.parse(component.observedAt) / AGENT_REREPORT_MS)
    }`;
}

function sameStatuses(
  left: ReadonlyMap<string, string> | null,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left === null || left.size !== right.size) return false;
  for (const [checkId, status] of right) {
    if (left.get(checkId) !== status) return false;
  }
  return true;
}

/** The user's home directory when the worker may read it; the isolation check compares the state directory with it. */
function homeDirectory(): string | null {
  try {
    return process.env.HOME ?? null;
  } catch {
    return null;
  }
}

/** The worker's own user id; null where the platform has none. */
function userId(): number | null {
  try {
    return process.getuid?.() ?? null;
  } catch {
    return null;
  }
}

/** True when the executor reports local readiness checks. */
export function hasReadinessChecks(state: SupervisorState): boolean {
  return typeof state.executor?.readinessChecks === "function";
}

/**
 * Claim hold: with readiness checks in play, no claim until a report for the
 * current inventory revision has been accepted, so a host that just
 * registered or repaired cannot claim before its first check lands.
 */
export function claimHeldForReadiness(state: SupervisorState): boolean {
  if (!hasReadinessChecks(state)) return false;
  const { inventoryRevision, reportedRevision } = state.readiness;
  return inventoryRevision === null || reportedRevision !== inventoryRevision;
}

/** Capabilities to request: configured ones minus locally failing ones. */
export function claimableCapabilities(state: SupervisorState): string[] {
  const failing = state.readiness.localCapabilityStatus;
  return state.config.capabilities.filter((capability) => {
    const status = failing.get(capability.toLowerCase());
    return status === undefined || status === "pass" ||
      status === "not_applicable";
  });
}

function logReadiness(event: string, details: Record<string, unknown>): void {
  console.warn(JSON.stringify({
    component: "worker-supervisor",
    event,
    ...details,
  }));
}

export async function installedGitCheck(
  path: string = GIT_EXECUTABLE,
): Promise<WorkerInventoryCheck> {
  const found = await stat(path).then(
    () => ({ status: "pass" as const }),
    (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT"
        ? {
          status: "fail" as const,
          reason: "Git is not installed on this machine.",
        }
        : {
          status: "unknown" as const,
          reason: "Bakery could not read whether Git is installed.",
        },
  );
  return {
    checkId: `${CAPABILITY_CHECK_PREFIX}git`,
    checkVersion: "git-presence-1",
    ...found,
    observedAt: new Date().toISOString(),
  };
}

async function withAgentlessChecks(
  state: SupervisorState,
  checks: readonly WorkerInventoryCheck[],
): Promise<readonly WorkerInventoryCheck[]> {
  const { agentInstallation, codingHarnesses } = state.config;
  if (!agentInstallation || codingHarnesses?.length) return checks;
  const reported = new Set(checks.map((check) => check.checkId));
  const agentless: WorkerInventoryCheck[] = [{
    checkId: `${CAPABILITY_CHECK_PREFIX}model`,
    checkVersion: "agent-presence-1",
    status: "fail",
    reason: "No coding agent is installed on this machine.",
    observedAt: new Date().toISOString(),
  }, await installedGitCheck()];
  return [
    ...checks,
    ...agentless.filter((check) => !reported.has(check.checkId)),
  ];
}

export async function refreshDetectedAgents(
  state: SupervisorState,
  signal: AbortSignal,
): Promise<void> {
  await state.agentDetection?.detect("refresh");
  await refreshReadiness(
    state,
    { inventoryRevision: 0, replayed: true },
    signal,
  );
}

/**
 * Called after an accepted heartbeat. Records the heartbeat's revision (never
 * from a replayed response, which may carry an older one), collects local
 * checks and reports them when the revision or a status changed or the last
 * accepted report is at least READINESS_REFRESH_MS old. Failures are logged
 * and retried on the next heartbeat; STATE_CONFLICT simply re-bases on the
 * next heartbeat's revision.
 */
export async function refreshReadiness(
  state: SupervisorState,
  heartbeat: { inventoryRevision: number; replayed: boolean },
  signal: AbortSignal,
): Promise<void> {
  const readinessChecks = state.executor?.readinessChecks;
  if (!state.executor || !readinessChecks && !state.agentDetection) return;
  await syncAccountFolders(state, signal);
  void state.agentDetection?.detectWhenDue();
  await state.agentDetection?.firstDetection();
  const readiness = state.readiness;
  if (!heartbeat.replayed) {
    readiness.inventoryRevision = heartbeat.inventoryRevision;
  }
  const revision = readiness.inventoryRevision;
  const hostGeneration = state.registration?.registrationGeneration;
  if (revision === null || hostGeneration === undefined) return;
  let capabilityChecks: WorkerInventoryCheck[];
  let checks: WorkerInventoryCheck[];
  let components: WorkerInventoryComponent[];
  try {
    const observedAt = new Date().toISOString();
    components = [
      ...await state.maintenance?.inventoryComponents?.(observedAt) ?? [],
      ...state.agentDetection?.inventoryComponents() ?? [],
      ...await state.toolchain?.inventoryComponents(observedAt) ?? [],
    ];
    capabilityChecks = configuredCapabilityChecks(
      state,
      await withAgentlessChecks(
        state,
        await readinessChecks?.call(state.executor) ?? [],
      ),
    );
    // The five machine checks the server requires travel with every report.
    checks = [
      ...await machineChecks({
        stateDir: state.config.stateDir,
        spoolPath: state.config.spoolPath,
        stopping: state.stopping,
        homeDir: homeDirectory(),
        uid: userId(),
      }),
      ...capabilityChecks,
    ];
  } catch (error) {
    logReadiness("readiness_checks_failed", {
      code: error instanceof Error ? error.name : "UNKNOWN",
    });
    return;
  }
  readiness.localCapabilityStatus = new Map(
    capabilityChecks.map((check) => [
      capabilityOf(check.checkId)!.toLowerCase(),
      check.status,
    ]),
  );
  const statuses = statusesOf(checks);
  for (const component of components) {
    statuses.set(
      `component:${component.componentKey}`,
      componentStatus(component),
    );
  }
  const now = state.monotonicNow();
  const due = readiness.reportedRevision !== revision ||
    !sameStatuses(readiness.reportedStatuses, statuses) ||
    readiness.reportedAtMs === null ||
    now - readiness.reportedAtMs >= READINESS_REFRESH_MS;
  if (!due) return;
  try {
    const response = await state.client.reportInventory({
      reportId: crypto.randomUUID(),
      expectedInventoryRevision: revision,
      hostGeneration,
      components,
      checks,
    }, signal);
    const accepted = response.value.inventoryRevision;
    readiness.inventoryRevision = accepted;
    readiness.reportedRevision = accepted;
    readiness.reportedStatuses = statuses;
    readiness.reportedAtMs = now;
  } catch (error) {
    if (state.stopping || signal.aborted) return;
    readiness.reportedRevision = null;
    readiness.reportedStatuses = null;
    const code = error instanceof WorkerRequestError
      ? error.code
      : "READINESS_REPORT_FAILED";
    logReadiness("readiness_report_failed", { code });
  }
}

async function syncAccountFolders(
  state: SupervisorState,
  signal: AbortSignal,
): Promise<void> {
  if (state.accountFolders === null) return;
  try {
    if (await state.accountFolders.sync(signal)) {
      await state.agentDetection?.detect("refresh");
    }
  } catch (error) {
    console.warn(JSON.stringify({
      component: "worker-supervisor",
      event: "account_folders_sync_failed",
      reason: error instanceof Error ? error.message : String(error),
    }));
  }
}
