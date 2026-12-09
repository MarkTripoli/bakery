import type { WorkflowActionName } from "../../../packages/contracts/src/workflow-action-registry.ts";
import type { WorkerExecutor } from "./executor.ts";
import { harnessFault } from "./harness-common.ts";
import type { JobAssignment, WorkerInventoryCheck } from "./types.ts";

const JOB_HARNESS_BY_WORKER_HARNESS: Readonly<Record<string, string>> = Object
  .freeze({
    claude: "claude_code",
    pi: "pi",
    codex: "codex",
  });

const KNOWN_JOB_HARNESSES: ReadonlySet<string> = new Set([
  "claude_code",
  "pi",
  "codex",
  "mastra",
]);

const HARNESS_INDEPENDENT_ACTIONS: ReadonlySet<string> = new Set<
  WorkflowActionName
>(["review.independent"]);

export function jobHarnessOf(workerHarness: string): string | undefined {
  return Object.hasOwn(JOB_HARNESS_BY_WORKER_HARNESS, workerHarness)
    ? JOB_HARNESS_BY_WORKER_HARNESS[workerHarness]
    : undefined;
}

export function requestedJobHarness(
  assignment: Pick<JobAssignment, "agentConfig">,
): string | undefined {
  const config: unknown = assignment.agentConfig;
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    return undefined;
  }
  const harness = (config as Record<string, unknown>).harness;
  return typeof harness === "string" ? harness : undefined;
}

export type HarnessExecutors = ReadonlyMap<string, WorkerExecutor>;

type Route =
  | { readonly executor: WorkerExecutor }
  | {
    readonly refusal: "HARNESS_UNKNOWN" | "HARNESS_NOT_ENABLED";
    readonly harness: string;
  };

function routeFor(
  executors: HarnessExecutors,
  fallback: WorkerExecutor,
  assignment: JobAssignment,
): Route {
  if (HARNESS_INDEPENDENT_ACTIONS.has(assignment.action)) {
    const owner = [fallback, ...executors.values()].find((executor) =>
      executor.supportedActions?.includes(assignment.action)
    );
    if (owner) return { executor: owner };
  }
  const harness = requestedJobHarness(assignment);
  if (harness === undefined) return { executor: fallback };
  const executor = executors.get(harness);
  if (executor) return { executor };
  return {
    refusal: KNOWN_JOB_HARNESSES.has(harness)
      ? "HARNESS_NOT_ENABLED"
      : "HARNESS_UNKNOWN",
    harness,
  };
}

function refusedOutcome(route: Exclude<Route, { executor: WorkerExecutor }>) {
  return harnessFault(
    route.refusal,
    route.refusal === "HARNESS_NOT_ENABLED"
      ? `This machine does not run the ${route.harness} agent the job asks for.`
      : `The job asks for an agent this worker does not know: ${route.harness}.`,
    422,
    false,
    "The job's agent is not available on this machine",
  );
}

const CHECK_STATUS_RANK: Readonly<Record<string, number>> = Object.freeze({
  fail: 3,
  unknown: 2,
  not_applicable: 1,
  pass: 0,
});

function worstChecks(
  lists: readonly (readonly WorkerInventoryCheck[])[],
): WorkerInventoryCheck[] {
  const byId = new Map<string, WorkerInventoryCheck>();
  for (const check of lists.flat()) {
    const current = byId.get(check.checkId);
    if (
      current === undefined ||
      (CHECK_STATUS_RANK[check.status] ?? 2) >
        (CHECK_STATUS_RANK[current.status] ?? 2)
    ) byId.set(check.checkId, check);
  }
  return [...byId.values()];
}

export function initializeOnce(executor: WorkerExecutor): WorkerExecutor {
  let ready: Promise<void> | undefined;
  return {
    ...executor,
    initialize() {
      ready ??= Promise.resolve(executor.initialize?.());
      return ready;
    },
    execute: executor.execute.bind(executor),
  };
}

export function createHarnessDispatchExecutor(
  executors: HarnessExecutors,
  fallback: WorkerExecutor,
): WorkerExecutor {
  const all = [...new Set([fallback, ...executors.values()])];
  return {
    supportedActions: [
      ...new Set(all.flatMap((executor) => executor.supportedActions ?? [])),
    ],
    capturesNativeOutput: fallback.capturesNativeOutput,
    async initialize() {
      for (const executor of all) await executor.initialize?.();
    },
    async readinessChecks() {
      return worstChecks(
        await Promise.all(
          all.map(async (executor) => await executor.readinessChecks?.() ?? []),
        ),
      );
    },
    async control(assignment, action, messageId, body) {
      const route = routeFor(executors, fallback, assignment);
      if (!("executor" in route) || !route.executor.control) {
        return "unsupported";
      }
      return await route.executor.control(assignment, action, messageId, body);
    },
    async credentialRedactionSecrets(assignment) {
      const route = routeFor(executors, fallback, assignment);
      if (!("executor" in route)) return [];
      return await route.executor.credentialRedactionSecrets?.(assignment) ??
        [];
    },
    attemptEnded(attemptId) {
      for (const executor of all) executor.attemptEnded?.(attemptId);
    },
    async execute(assignment, signal, output, preparedSkills) {
      const route = routeFor(executors, fallback, assignment);
      if (!("executor" in route)) return refusedOutcome(route);
      return await route.executor.execute(
        assignment,
        signal,
        output,
        preparedSkills,
      );
    },
  };
}
