import {
  type AppliedLabel,
  checkLabelMergeGates,
  evaluateLabels,
  LABEL_PRIORITY_RANKS,
  LABEL_RULE_APPLIED_EVENT,
  type LabelActor,
  LabelBehavioursSchema,
  type LabelEvaluation,
  type LabelMergeCheck,
  type LabelPriorityRank,
  type LabelRule,
  type LabelRuleAction,
  LabelRuleActionSchema,
  type LabelRuleItemKind,
  normalizeLabelName,
  TrustedActorsSchema,
} from "@bakery/contracts/label-rules";
import {
  appendDomainEvent,
  nextAggregateVersion,
  type PgTransactionClient,
} from "@bakery/persistence";
import { GONE_STATE } from "../integrations/remote-facts.ts";

export type LabelRuleItem = Readonly<{
  kind: LabelRuleItemKind;
  ref: string;
  taskId: string | null;
  repositoryId: string | null;
  eventFields?: Readonly<Record<string, string | number>>;
}>;

type Cause = Readonly<{ ruleId: string; ruleName: string; label: string }>;

export type LabelRuleEffects = Readonly<{
  priority: (Cause & { rank: LabelPriorityRank }) | null;
  hold: Cause | null;
  route: (Cause & { to: string }) | null;
  workflows: readonly string[];
  workflowStarts: readonly string[];
  mergeGates: Readonly<Record<string, boolean>>;
  ignored: readonly string[];
}>;

export const NO_LABEL_RULE_EFFECTS: LabelRuleEffects = Object.freeze({
  priority: null,
  hold: null,
  route: null,
  workflows: [],
  workflowStarts: [],
  mergeGates: {},
  ignored: [],
});

type PlannedAction = Omit<LabelRuleAction, "itemKind" | "itemRef">;

export type LabelRulePlan = Readonly<{
  effects: LabelRuleEffects;
  actions: readonly PlannedAction[];
}>;

const UNRANKED_ORDINAL = LABEL_PRIORITY_RANKS.indexOf("high") + 1;

export function priorityOrdinal(rank: LabelPriorityRank | null): number {
  if (rank === null) return UNRANKED_ORDINAL;
  const index = LABEL_PRIORITY_RANKS.indexOf(rank);
  return index < UNRANKED_ORDINAL ? index : index + 1;
}

function causeOf(cause: Cause): Cause {
  return {
    ruleId: cause.ruleId,
    ruleName: cause.ruleName,
    label: cause.label,
  };
}

function sameCause(left: Cause | null, right: Cause | null): boolean {
  return left?.ruleId === right?.ruleId;
}

function workflowKey(ruleId: string, workflow: string): string {
  return `${ruleId}:${workflow}`;
}

function startKey(workflowKeyValue: string, startId: string): string {
  return `${workflowKeyValue}:${startId}`;
}

function startsOf(
  workflowStarts: readonly string[],
  workflowKeyValue: string,
): string[] {
  const prefix = `${workflowKeyValue}:`;
  return workflowStarts.filter((key) => key.startsWith(prefix)).map((key) =>
    key.slice(prefix.length)
  );
}

function ignoredKey(ruleId: string, behaviour: string): string {
  return `${ruleId}:${behaviour}`;
}

export function planLabelRuleActions(
  previous: LabelRuleEffects,
  evaluation: LabelEvaluation,
): LabelRulePlan {
  const actions: PlannedAction[] = [];
  const next = evaluation.priority;
  if (next !== null) {
    if (
      !sameCause(previous.priority, next) ||
      previous.priority?.rank !== next.rank
    ) {
      actions.push({ ...causeOf(next), action: "ranked", detail: next.rank });
    }
  } else if (previous.priority !== null) {
    actions.push({
      ...causeOf(previous.priority),
      action: "rank_cleared",
      detail: null,
    });
  }
  if (evaluation.hold !== null && !sameCause(previous.hold, evaluation.hold)) {
    if (previous.hold !== null) {
      actions.push({
        ...causeOf(previous.hold),
        action: "resumed",
        detail: null,
      });
    }
    actions.push({ ...causeOf(evaluation.hold), action: "held", detail: null });
  } else if (evaluation.hold === null && previous.hold !== null) {
    actions.push({
      ...causeOf(previous.hold),
      action: "resumed",
      detail: null,
    });
  }
  const route = evaluation.route;
  if (route !== null) {
    if (!sameCause(previous.route, route) || previous.route?.to !== route.to) {
      actions.push({ ...causeOf(route), action: "routed", detail: route.to });
    }
  } else if (previous.route !== null) {
    actions.push({
      ...causeOf(previous.route),
      action: "route_cleared",
      detail: previous.route.to,
    });
  }
  const workflows: string[] = [];
  for (const workflow of evaluation.workflows) {
    const key = workflowKey(workflow.ruleId, workflow.workflow);
    workflows.push(key);
    if (!previous.workflows.includes(key)) {
      actions.push({
        ...causeOf(workflow),
        action: "workflow_triggered",
        detail: workflow.workflow,
      });
    }
  }
  const mergeGates: Record<string, boolean> = {};
  for (const gate of evaluation.mergeGates) {
    mergeGates[gate.ruleId] = gate.satisfied;
    if (previous.mergeGates[gate.ruleId] !== gate.satisfied) {
      actions.push({
        ...causeOf(gate),
        action: gate.satisfied ? "merge_gate_passed" : "merge_gate_failed",
        detail: gate.satisfied ? null : "label_missing",
      });
    }
  }
  const ignored: string[] = [];
  for (const entry of evaluation.ignored) {
    const key = ignoredKey(entry.ruleId, entry.behaviour);
    ignored.push(key);
    if (!previous.ignored.includes(key)) {
      actions.push({
        ...causeOf(entry),
        action: "behaviour_ignored",
        detail: `${entry.behaviour}:${entry.reason}`,
      });
    }
  }
  return {
    effects: {
      priority: next === null ? null : { ...causeOf(next), rank: next.rank },
      hold: evaluation.hold === null ? null : causeOf(evaluation.hold),
      route: route === null ? null : { ...causeOf(route), to: route.to },
      workflows,
      workflowStarts: previous.workflowStarts.filter((key) =>
        workflows.some((workflow) => key.startsWith(`${workflow}:`))
      ),
      mergeGates,
      ignored,
    },
    actions,
  };
}

type RuleRow = {
  id: string;
  name: string;
  description: string;
  behaviours: unknown;
  trusted_actors: unknown;
  enabled: boolean;
};

export async function readEnabledLabelRules(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<LabelRule[]> {
  const rows = await transaction.query<RuleRow>(
    `select id, name, description, behaviours, trusted_actors, enabled
       from bakery.label_rules
      where organization_id = $1 and enabled
      order by normalized_name, id`,
    [organizationId],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    behaviours: LabelBehavioursSchema.parse(row.behaviours),
    trustedActors: TrustedActorsSchema.parse(row.trusted_actors),
    enabled: row.enabled,
  }));
}

export function gatingLabelNames(rules: readonly LabelRule[]): string[] {
  return rules.filter((rule) =>
    rule.behaviours.some(({ kind }) =>
      kind === "mergeGate" || kind === "triggerWorkflow"
    )
  ).map((rule) => normalizeLabelName(rule.name));
}

type StateRow = {
  id: string;
  labels: unknown;
  effects: unknown;
  version: number;
  observed_at: Date | null;
};

function parseActor(value: unknown): LabelActor {
  if (
    typeof value === "object" && value !== null &&
    (value as { kind?: unknown }).kind === "unknown"
  ) {
    return { kind: "unknown" };
  }
  if (
    typeof value === "object" && value !== null &&
    (value as { kind?: unknown }).kind === "external" &&
    typeof (value as { login?: unknown }).login === "string"
  ) {
    return { kind: "external", login: (value as { login: string }).login };
  }
  if (
    typeof value === "object" && value !== null &&
    (value as { kind?: unknown }).kind === "member"
  ) {
    return { kind: "member" };
  }
  return { kind: "unknown" };
}

export function parseStoredLabels(value: unknown): AppliedLabel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    typeof entry === "object" && entry !== null &&
      typeof (entry as { name?: unknown }).name === "string"
      ? [{
        name: (entry as { name: string }).name,
        appliedBy: parseActor((entry as { appliedBy?: unknown }).appliedBy),
      }]
      : []
  );
}

function parseEffects(value: unknown): LabelRuleEffects {
  if (typeof value !== "object" || value === null) return NO_LABEL_RULE_EFFECTS;
  const stored = value as Partial<LabelRuleEffects>;
  return {
    priority: stored.priority ?? null,
    hold: stored.hold ?? null,
    route: stored.route ?? null,
    workflows: Array.isArray(stored.workflows) ? stored.workflows : [],
    workflowStarts: Array.isArray(stored.workflowStarts)
      ? stored.workflowStarts
      : [],
    mergeGates:
      typeof stored.mergeGates === "object" && stored.mergeGates !== null
        ? stored.mergeGates
        : {},
    ignored: Array.isArray(stored.ignored) ? stored.ignored : [],
  };
}

export type WorkflowTrigger = (
  transaction: PgTransactionClient,
  request: Readonly<{
    organizationId: string;
    item: LabelRuleItem;
    workflow: string;
    startedStarts: readonly string[];
  }>,
) => Promise<WorkflowTriggerOutcome>;

export type WorkflowTriggerOutcome = Readonly<{
  started: readonly string[];
  pending: boolean;
  outcome: string;
}>;

export type LabelRuleApplication = Readonly<{
  evaluation: LabelEvaluation;
  actions: readonly LabelRuleAction[];
  held: boolean;
}>;

async function fireWorkflows(
  transaction: PgTransactionClient,
  context: Readonly<{
    organizationId: string;
    item: LabelRuleItem;
    triggerWorkflow: WorkflowTrigger | undefined;
  }>,
  plan: LabelRulePlan,
): Promise<LabelRulePlan> {
  const actions: PlannedAction[] = [];
  const unfired = new Set<string>();
  const workflowStarts = [...plan.effects.workflowStarts];
  for (const planned of plan.actions) {
    if (planned.action !== "workflow_triggered") {
      actions.push(planned);
      continue;
    }
    const workflow = planned.detail ?? "";
    const key = workflowKey(planned.ruleId, workflow);
    const fired = context.triggerWorkflow === undefined
      ? null
      : await context.triggerWorkflow(transaction, {
        organizationId: context.organizationId,
        item: context.item,
        workflow,
        startedStarts: startsOf(workflowStarts, key),
      });
    if (fired === null || fired.pending) unfired.add(key);
    if (fired !== null && fired.started.length > 0) {
      workflowStarts.push(...fired.started.map((id) => startKey(key, id)));
      actions.push({ ...planned, detail: `${workflow}:${fired.outcome}` });
    }
  }
  return {
    effects: {
      ...plan.effects,
      workflows: plan.effects.workflows.filter((key) => !unfired.has(key)),
      workflowStarts,
    },
    actions,
  };
}

export type LabelRuleInput = Readonly<{
  organizationId: string;
  item: LabelRuleItem;
  labels: readonly AppliedLabel[];
  traceId: string;
  triggerWorkflow?: WorkflowTrigger;
  observedAt?: string | null;
}>;

export type StoredLabelRules = Readonly<{
  evaluation: LabelEvaluation;
  held: boolean;
  record: () => Promise<readonly LabelRuleAction[]>;
}>;

export async function applyLabelRules(
  transaction: PgTransactionClient,
  input: LabelRuleInput,
): Promise<LabelRuleApplication> {
  const stored = await storeLabelRules(transaction, input);
  return {
    evaluation: stored.evaluation,
    actions: await stored.record(),
    held: stored.held,
  };
}

export async function storeLabelRules(
  transaction: PgTransactionClient,
  input: LabelRuleInput,
): Promise<StoredLabelRules> {
  const { organizationId, item } = input;
  const rules = await readEnabledLabelRules(transaction, organizationId);
  const evaluation = evaluateLabels(rules, input.labels);
  const stored = await lockItemState(
    transaction,
    organizationId,
    item,
    rules.length > 0,
  );
  if (stored === undefined) {
    return { evaluation, held: false, record: () => Promise.resolve([]) };
  }
  if (isOlderObservation(input.observedAt ?? null, stored.observed_at)) {
    const kept = parseEffects(stored.effects);
    return {
      evaluation: evaluateLabels(rules, parseStoredLabels(stored.labels)),
      held: kept.hold !== null,
      record: () => Promise.resolve([]),
    };
  }
  const plan = await fireWorkflows(
    transaction,
    { organizationId, item, triggerWorkflow: input.triggerWorkflow },
    planLabelRuleActions(parseEffects(stored.effects), evaluation),
  );
  const id = stored.id;
  await transaction.query(
    `update bakery.label_rule_item_states
        set task_id = coalesce($2::uuid, task_id),
            repository_id = coalesce($3::uuid, repository_id),
            labels = $4::jsonb,
            effects = $5::jsonb,
            priority_ordinal = $6,
            held = $7,
            observed_at = greatest(observed_at, $8::timestamptz),
            updated_at = now(),
            version = version + 1
      where id = $1`,
    [
      id,
      item.taskId,
      item.repositoryId,
      JSON.stringify(input.labels),
      JSON.stringify(plan.effects),
      priorityOrdinal(plan.effects.priority?.rank ?? null),
      plan.effects.hold !== null,
      input.observedAt ?? null,
    ],
  );
  const record = async (): Promise<readonly LabelRuleAction[]> => {
    const recorded: LabelRuleAction[] = [];
    for (const planned of plan.actions) {
      const action = LabelRuleActionSchema.parse({
        ...planned,
        itemKind: item.kind,
        itemRef: item.ref,
      });
      await appendDomainEvent(transaction, {
        organizationId,
        taskId: item.taskId,
        repositoryId: item.repositoryId,
        eventType: LABEL_RULE_APPLIED_EVENT,
        aggregateId: id,
        aggregateVersion: await nextAggregateVersion(
          transaction,
          organizationId,
          id,
          LABEL_RULE_APPLIED_EVENT,
        ),
        payload: action,
        traceId: input.traceId,
      });
      recorded.push(action);
    }
    return recorded;
  };
  return { evaluation, held: plan.effects.hold !== null, record };
}

export function isOlderObservation(
  observedAt: string | null,
  storedAt: Date | null,
): boolean {
  if (observedAt === null || storedAt === null) return false;
  return Date.parse(observedAt) < storedAt.getTime();
}

async function lockItemState(
  transaction: PgTransactionClient,
  organizationId: string,
  item: LabelRuleItem,
  create: boolean,
): Promise<StateRow | undefined> {
  if (create) {
    await transaction.query(
      `insert into bakery.label_rule_item_states (
         id, organization_id, item_kind, item_ref, task_id, repository_id
       ) values ($1, $2, $3, $4, $5, $6)
       on conflict (organization_id, item_kind, item_ref) do nothing`,
      [
        crypto.randomUUID(),
        organizationId,
        item.kind,
        item.ref,
        item.taskId,
        item.repositoryId,
      ],
    );
  }
  const found = await transaction.query<StateRow>(
    `select id, labels, effects, version, observed_at
       from bakery.label_rule_item_states
      where organization_id = $1 and item_kind = $2 and item_ref = $3
        for update`,
    [organizationId, item.kind, item.ref],
  );
  return found.rows[0];
}

export async function readLabelHold(
  transaction: PgTransactionClient,
  organizationId: string,
  item: Pick<LabelRuleItem, "kind" | "ref">,
): Promise<Cause | null> {
  const found = await transaction.query<{ effects: unknown }>(
    `select effects from bakery.label_rule_item_states
      where organization_id = $1 and item_kind = $2 and item_ref = $3
        and held`,
    [organizationId, item.kind, item.ref],
  );
  const row = found.rows[0];
  return row === undefined ? null : parseEffects(row.effects).hold;
}

export function rankByLabelPriority<Item>(
  items: readonly Item[],
  ordinals: ReadonlyMap<string, number>,
  refOf: (item: Item) => string,
): Item[] {
  return items.map((item, index) => ({
    item,
    index,
    ordinal: ordinals.get(refOf(item)) ?? UNRANKED_ORDINAL,
  })).sort((left, right) =>
    left.ordinal - right.ordinal || left.index - right.index
  ).map(({ item }) => item);
}

export async function labelMergeCheckForTask(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<LabelMergeCheck> {
  const rules = (await readEnabledLabelRules(transaction, organizationId))
    .filter((rule) => rule.behaviours.some(({ kind }) => kind === "mergeGate"));
  if (rules.length === 0) return { passed: true, failures: [] };
  const states = await transaction.query<{ labels: unknown; stale: boolean }>(
    `select state.labels,
            exists (
              select 1
                from bakery.ticket_sources as source
                join bakery.integration_remote_facts as fact
                  on fact.organization_id = source.organization_id
                 and fact.resource_id = source.integration_resource_id
                 and fact.kind = 'issue'
               where state.item_kind = 'linked_issue'
                 and source.organization_id = state.organization_id
                 and source.id::text = split_part(state.item_ref, '#', 1)
                 and fact.number::text = split_part(state.item_ref, '#', 2)
                 and (state.observed_at is null
                   or fact.state = $3
                   or fact.provider_updated_at > state.observed_at)
            ) as stale
       from bakery.label_rule_item_states as state
      where state.organization_id = $1
        and (
          (state.item_kind = 'task' and state.item_ref = $2::text)
          or state.task_id = $2::uuid
          or (state.item_kind = 'linked_issue' and state.item_ref in (
            select ticket.ticket_source_id::text || '#' || ticket.number
              from bakery.ticket_task_links as link
              join bakery.external_tickets as ticket
                on ticket.organization_id = link.organization_id
               and ticket.id = link.external_ticket_id
             where link.organization_id = $1 and link.task_id = $2::uuid
          ))
        )`,
    [organizationId, taskId, GONE_STATE],
  );
  const labels = states.rows.flatMap((row) =>
    row.stale ? [] : parseStoredLabels(row.labels)
  );
  return checkLabelMergeGates(evaluateLabels(rules, labels));
}

export function linkedIssueRef(sourceId: string, number: number): string {
  return `${sourceId}#${number}`;
}
