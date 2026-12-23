import type { PgTransactionClient } from "../../platform/database.ts";

export const UNDELIVERED_REASONS = Object.freeze(
  [
    "no_code_change",
    "checks_not_run",
    "review_not_run",
    "push_refused",
    "push_not_run",
    "pull_request_not_opened",
  ] as const,
);
export type UndeliveredReason = typeof UNDELIVERED_REASONS[number];

export const DELIVERING_PRESET_ID = "fixed-coding";

export type DeliveryStepFact = Readonly<{
  action: string | null;
  status: string;
  output: unknown;
}>;

const REVISION_ACTIONS: ReadonlySet<string> = new Set([
  "harness.implement",
  "harness.repair",
]);
const CHECK_ACTION = "quality.check";
const REVIEW_ACTION = "review.independent";
const PUSH_ACTION = "delivery.push_run_branch";
const PULL_REQUEST_ACTION = "delivery.open_pull_request";
const REFUSED_STATUSES: ReadonlySet<string> = new Set(["failed", "canceled"]);

function completedOf(
  steps: readonly DeliveryStepFact[],
  matches: (action: string) => boolean,
): DeliveryStepFact[] {
  return steps.filter((step) =>
    step.status === "completed" && step.action !== null &&
    matches(step.action)
  );
}

function shaField(
  output: unknown,
  field: "headSha" | "baseSha",
): string | null {
  if (output === null || typeof output !== "object" || Array.isArray(output)) {
    return null;
  }
  const value = (output as Record<string, unknown>)[field];
  return typeof value === "string" && value !== "" ? value : null;
}

function revisionLeftBaseUnchanged(step: DeliveryStepFact): boolean {
  const headSha = shaField(step.output, "headSha");
  return headSha !== null && headSha === shaField(step.output, "baseSha");
}

function noRevisionChangedCode(steps: readonly DeliveryStepFact[]): boolean {
  const revisions = completedOf(
    steps,
    (action) => REVISION_ACTIONS.has(action),
  );
  return revisions.length > 0 && revisions.every(revisionLeftBaseUnchanged);
}

export function lastChangedHeadSha(
  steps: readonly DeliveryStepFact[],
): string | null {
  const changed = completedOf(steps, (action) => REVISION_ACTIONS.has(action))
    .filter((step) =>
      shaField(step.output, "headSha") !== null &&
      !revisionLeftBaseUnchanged(step)
    );
  const last = changed[changed.length - 1];
  return last === undefined ? null : shaField(last.output, "headSha");
}

export function pushedHeadShas(
  steps: readonly DeliveryStepFact[],
): string[] {
  return completedOf(steps, (action) => action === PUSH_ACTION)
    .map((step) => shaField(step.output, "headSha"))
    .filter((sha): sha is string => sha !== null);
}

function ran(steps: readonly DeliveryStepFact[], action: string): boolean {
  return completedOf(steps, (candidate) => candidate === action).length > 0;
}

function refused(steps: readonly DeliveryStepFact[], action: string): boolean {
  return steps.some((step) =>
    step.action === action && REFUSED_STATUSES.has(step.status)
  );
}

export function undeliveredReason(
  steps: readonly DeliveryStepFact[],
): UndeliveredReason | null {
  if (noRevisionChangedCode(steps)) return "no_code_change";
  if (!ran(steps, CHECK_ACTION)) return "checks_not_run";
  if (!ran(steps, REVIEW_ACTION)) return "review_not_run";
  if (!ran(steps, PUSH_ACTION)) {
    return refused(steps, PUSH_ACTION) ? "push_refused" : "push_not_run";
  }
  if (!ran(steps, PULL_REQUEST_ACTION)) return "pull_request_not_opened";
  return null;
}

export async function runMustDeliver(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly workflowVersionId: string | null;
  },
): Promise<boolean> {
  if (input.workflowVersionId === null) return false;
  const found = await transaction.query<{ catalogKey: string | null }>(
    `select definition.origin_catalog_key as "catalogKey"
       from bakery.workflow_versions version
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where version.organization_id = $1
        and version.id = $2
        and definition.origin_kind = 'catalog'`,
    [input.organizationId, input.workflowVersionId],
  );
  return found.rows[0]?.catalogKey === DELIVERING_PRESET_ID;
}

export async function readDeliveryStepFacts(
  transaction: PgTransactionClient,
  input: { readonly organizationId: string; readonly runId: string },
): Promise<DeliveryStepFact[]> {
  const found = await transaction.query<DeliveryStepFact>(
    `select coalesce(step.dispatch ->> 'action', job.action) as action,
            step.status, step.output
       from bakery.run_steps step
       left join lateral (
         select candidate.action
           from bakery.jobs candidate
          where candidate.organization_id = step.organization_id
            and candidate.run_step_id = step.id
          order by candidate.created_at desc
          limit 1
       ) job on true
      where step.organization_id = $1 and step.run_id = $2
        and step.iteration >= 0
      order by step.finished_at asc nulls last, step.id asc`,
    [input.organizationId, input.runId],
  );
  return found.rows;
}

export async function readUndeliveredReason(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runId: string;
    readonly workflowVersionId: string | null;
  },
): Promise<UndeliveredReason | null> {
  if (!await runMustDeliver(transaction, input)) return null;
  return undeliveredReason(await readDeliveryStepFacts(transaction, input));
}
