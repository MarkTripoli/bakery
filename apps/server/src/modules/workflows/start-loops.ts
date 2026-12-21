import {
  authoredStepsUsing,
  findStartLoop,
  humanAskIssues,
  startedWorkflowIds,
  startLoopSentence,
  WORKFLOW_START_ACTION,
} from "@bakery/contracts/workflow-chains";
import { workflowStepIssues } from "@bakery/contracts/workflow-steps";
import type { PgTransactionClient } from "../../platform/database.ts";
import { principalMayRunWorkflow } from "../work/workflow-run-access.ts";
import type { WorkflowValidationIssue } from "./validation.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GRAPH_ROUNDS = 16;

function pointer(segments: readonly (string | number)[]): string {
  return segments.map((segment) =>
    `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`
  ).join("");
}

type StartStep = Readonly<{ target: string; path: string }>;

function startSteps(definition: unknown): StartStep[] {
  const steps: StartStep[] = [];
  for (const step of authoredStepsUsing(definition, WORKFLOW_START_ACTION)) {
    const given = step.with;
    const target = typeof given === "object" && given !== null &&
        !Array.isArray(given)
      ? (given as Record<string, unknown>)["workflow"]
      : undefined;
    if (typeof target !== "string" || !UUID.test(target)) continue;
    steps.push({
      target: target.toLowerCase(),
      path: pointer([...step.path, "with", "workflow"]),
    });
  }
  return steps;
}

type StartedDefinition = Readonly<{
  id: string;
  name: string;
  spec: unknown;
}>;

async function loadStartedDefinitions(
  transaction: PgTransactionClient,
  organizationId: string,
  ids: readonly string[],
): Promise<StartedDefinition[]> {
  if (ids.length === 0) return [];
  const found = await transaction.query<StartedDefinition>(
    `select definition.id, definition.name, version.normalized_spec as spec
       from bakery.workflow_definitions definition
       left join bakery.workflow_versions version
         on version.organization_id = definition.organization_id
        and version.id = definition.active_version_id
      where definition.organization_id = $1
        and definition.id = any($2::uuid[])`,
    [organizationId, ids],
  );
  return found.rows.map((row) => ({ ...row, id: row.id.toLowerCase() }));
}

export async function workflowChainIssues(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    workflowId: string | null;
    principalId: string;
    definition: unknown;
  }>,
): Promise<WorkflowValidationIssue[]> {
  const issues: WorkflowValidationIssue[] = [
    ...humanAskIssues(facts.definition),
    ...workflowStepIssues(facts.definition),
  ].map((issue) => ({
    path: pointer(issue.path),
    code: issue.code,
    message: issue.message,
  }));
  const steps = startSteps(facts.definition);
  if (steps.length === 0) return issues;
  const self = facts.workflowId?.toLowerCase() ?? null;
  const names = new Map<string, string>();
  const starts = new Map<string, readonly string[]>();
  if (self !== null) {
    const own = await loadStartedDefinitions(
      transaction,
      facts.organizationId,
      [self],
    );
    names.set(self, own[0]?.name ?? "This workflow");
    starts.set(self, startedWorkflowIds(facts.definition));
  }
  let wanted = [...new Set(steps.map((step) => step.target))];
  const known = new Set<string>();
  for (let round = 0; round < GRAPH_ROUNDS && wanted.length > 0; round++) {
    const loaded = await loadStartedDefinitions(
      transaction,
      facts.organizationId,
      wanted.filter((id) => id !== self),
    );
    const next: string[] = [];
    for (const row of loaded) {
      known.add(row.id);
      if (!names.has(row.id)) names.set(row.id, row.name);
      const targets = startedWorkflowIds(row.spec);
      starts.set(row.id, targets);
      next.push(...targets);
    }
    wanted = [...new Set(next)].filter((id) => id !== self && !starts.has(id));
  }
  for (const step of steps) {
    if (step.target !== self && !known.has(step.target)) {
      issues.push({
        path: step.path,
        code: "workflow_start_unavailable",
        message:
          "The workflow this step starts does not exist in this organization.",
      });
    }
  }
  for (const step of steps) {
    if (!known.has(step.target) && step.target !== self) continue;
    const allowed = await principalMayRunWorkflow(
      transaction,
      facts.organizationId,
      facts.principalId,
      step.target,
    );
    if (!allowed) {
      issues.push({
        path: step.path,
        code: "workflow_start_not_allowed",
        message: `You can't run ${
          names.get(step.target) ?? "that workflow"
        }, so this step can't start it.`,
      });
    }
  }
  if (self === null) return issues;
  const loop = findStartLoop(starts, self);
  if (loop !== null) {
    const step = steps.find((candidate) => candidate.target === loop[1]);
    issues.push({
      path: step?.path ?? "",
      code: "workflow_start_loop",
      message: startLoopSentence(
        loop.map((id) => names.get(id) ?? "An unnamed workflow"),
      ),
    });
  }
  return issues;
}
