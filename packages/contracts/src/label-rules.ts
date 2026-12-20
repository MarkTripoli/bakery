import { z } from "zod";

export const LABEL_BEHAVIOUR_KINDS = Object.freeze(
  [
    "route",
    "priority",
    "mergeGate",
    "needsOwnerInput",
    "triggerWorkflow",
  ] as const,
);
export type LabelBehaviourKind = typeof LABEL_BEHAVIOUR_KINDS[number];

export const GATING_LABEL_BEHAVIOUR_KINDS: ReadonlySet<LabelBehaviourKind> =
  new Set(["mergeGate", "triggerWorkflow"]);

export const LABEL_PRIORITY_RANKS = Object.freeze(
  ["top", "high", "low", "bottom"] as const,
);
export type LabelPriorityRank = typeof LABEL_PRIORITY_RANKS[number];

export const MAX_LABEL_RULE_NAME_LENGTH = 100;
export const MAX_LABEL_RULE_DESCRIPTION_LENGTH = 500;
export const MAX_TRUSTED_ACTORS = 50;
const MAX_ACTOR_LOGIN_LENGTH = 100;
const MAX_TARGET_LENGTH = 128;

const NO_CONTROL_CHARACTERS = /^[^\p{Cc}]*$/u;

export const LabelRuleNameSchema = z.string().trim().min(1).max(
  MAX_LABEL_RULE_NAME_LENGTH,
).regex(NO_CONTROL_CHARACTERS, "A label name has no control characters.")
  .describe(
    "The label name the rule reacts to, as it appears on GitHub, GitLab or a Bakery task, such as priority:high. Matched without regard to case or surrounding spaces.",
  );

export const LabelRuleDescriptionSchema = z.string().trim().min(1).max(
  MAX_LABEL_RULE_DESCRIPTION_LENGTH,
).describe(
  "One plain sentence saying what the label does, shown next to the label wherever its behaviour applies.",
);

const TargetSchema = z.string().trim().min(1).max(MAX_TARGET_LENGTH).describe(
  "Stable key of the team, agent or workflow the behaviour points at.",
);

export const LabelBehaviourSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("route").describe(
      "Sends the labelled item to a team or an agent.",
    ),
    to: TargetSchema,
  }).strict().describe("Routes the labelled item to one team or agent."),
  z.object({
    kind: z.literal("priority").describe(
      "Moves the labelled item within its queue.",
    ),
    rank: z.enum(LABEL_PRIORITY_RANKS).describe(
      "Where the item goes in its queue: top, high, low or bottom.",
    ),
  }).strict().describe("Ranks the labelled item in its queue."),
  z.object({
    kind: z.literal("mergeGate").describe(
      "A change request merges only while it carries the label.",
    ),
  }).strict().describe("Holds a merge until the label is present."),
  z.object({
    kind: z.literal("needsOwnerInput").describe(
      "Stops the labelled item and tells the owner it needs an answer; removing the label resumes it.",
    ),
  }).strict().describe("Holds the labelled item for the owner."),
  z.object({
    kind: z.literal("triggerWorkflow").describe(
      "Starts a workflow when the label is added.",
    ),
    workflow: TargetSchema,
  }).strict().describe("Starts one workflow for the labelled item."),
]).describe("One thing Bakery does when an item carries the label.");
export type LabelBehaviour = z.infer<typeof LabelBehaviourSchema>;

export const LabelBehavioursSchema = z.array(LabelBehaviourSchema).min(1).max(
  LABEL_BEHAVIOUR_KINDS.length,
).refine(
  (behaviours) =>
    new Set(behaviours.map(({ kind }) => kind)).size === behaviours.length,
  { message: "Each kind of behaviour is listed once." },
).describe(
  "What the label does, at least one behaviour and each kind at most once.",
);

export const TrustedActorsSchema = z.array(
  z.string().trim().min(1).max(MAX_ACTOR_LOGIN_LENGTH).regex(
    NO_CONTROL_CHARACTERS,
    "A login has no control characters.",
  ).describe("A GitHub or GitLab login."),
).max(MAX_TRUSTED_ACTORS).describe(
  "Logins on linked hosts whose label may merge-gate or start a workflow. Members of the workspace are always trusted; anyone else's gating label is ignored and the reason recorded.",
);

export const LabelRuleSchema = z.object({
  id: z.string().uuid().describe("Stable identifier of the rule."),
  name: LabelRuleNameSchema,
  description: LabelRuleDescriptionSchema,
  behaviours: LabelBehavioursSchema,
  trustedActors: TrustedActorsSchema,
  enabled: z.boolean().describe(
    "False keeps the rule but stops Bakery acting on the label.",
  ),
}).strict().describe(
  "A workspace rule that gives one label a meaning Bakery acts on.",
);
export type LabelRule = z.infer<typeof LabelRuleSchema>;

export type LabelActor =
  | Readonly<{ kind: "member" }>
  | Readonly<{ kind: "external"; login: string }>
  | Readonly<{ kind: "unknown" }>;

export type LabelIgnoredReason = "actor_not_trusted" | "actor_unknown";

export type AppliedLabel = Readonly<{ name: string; appliedBy: LabelActor }>;

type Cause = Readonly<{ ruleId: string; ruleName: string; label: string }>;

export type LabelEvaluation = Readonly<{
  route: (Cause & { to: string }) | null;
  priority: (Cause & { rank: LabelPriorityRank }) | null;
  hold: Cause | null;
  workflows: readonly (Cause & { workflow: string })[];
  mergeGates: readonly (Cause & { satisfied: boolean })[];
  ignored: readonly (Cause & {
    behaviour: LabelBehaviourKind;
    reason: LabelIgnoredReason;
  })[];
}>;

export type LabelMergeCheck = Readonly<{
  passed: boolean;
  failures: readonly (Cause & { reason: "label_missing" })[];
}>;

export function normalizeLabelName(name: string): string {
  return name.trim().toLowerCase();
}

function isTrusted(rule: LabelRule, actor: LabelActor): boolean {
  if (actor.kind === "member") return true;
  if (actor.kind === "unknown") return false;
  const login = actor.login.trim().toLowerCase();
  return rule.trustedActors.some((trusted) =>
    trusted.trim().toLowerCase() === login
  );
}

function byRuleName(left: LabelRule, right: LabelRule): number {
  const a = normalizeLabelName(left.name);
  const b = normalizeLabelName(right.name);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function evaluateLabels(
  rules: readonly LabelRule[],
  labels: readonly AppliedLabel[],
): LabelEvaluation {
  const present = new Map<string, AppliedLabel>();
  for (const label of labels) {
    const key = normalizeLabelName(label.name);
    const seen = present.get(key);
    if (!seen || label.appliedBy.kind === "member") present.set(key, label);
  }
  let route: LabelEvaluation["route"] = null;
  let priority: LabelEvaluation["priority"] = null;
  let hold: LabelEvaluation["hold"] = null;
  const workflows: (Cause & { workflow: string })[] = [];
  const mergeGates: (Cause & { satisfied: boolean })[] = [];
  const ignored: (Cause & {
    behaviour: LabelBehaviourKind;
    reason: LabelIgnoredReason;
  })[] = [];
  for (
    const rule of [...rules].filter(({ enabled }) => enabled).sort(byRuleName)
  ) {
    const applied = present.get(normalizeLabelName(rule.name));
    const cause: Cause = {
      ruleId: rule.id,
      ruleName: rule.name,
      label: applied?.name ?? rule.name,
    };
    for (const behaviour of rule.behaviours) {
      const trusted = applied !== undefined &&
        isTrusted(rule, applied.appliedBy);
      if (
        applied !== undefined && !trusted &&
        GATING_LABEL_BEHAVIOUR_KINDS.has(behaviour.kind)
      ) {
        ignored.push({
          ...cause,
          behaviour: behaviour.kind,
          reason: applied.appliedBy.kind === "unknown"
            ? "actor_unknown"
            : "actor_not_trusted",
        });
      }
      switch (behaviour.kind) {
        case "mergeGate":
          mergeGates.push({ ...cause, satisfied: trusted });
          break;
        case "route":
          if (applied && route === null) route = { ...cause, to: behaviour.to };
          break;
        case "priority":
          if (
            applied && (priority === null ||
              LABEL_PRIORITY_RANKS.indexOf(behaviour.rank) <
                LABEL_PRIORITY_RANKS.indexOf(priority.rank))
          ) priority = { ...cause, rank: behaviour.rank };
          break;
        case "needsOwnerInput":
          if (applied && hold === null) hold = cause;
          break;
        case "triggerWorkflow":
          if (trusted) {
            workflows.push({ ...cause, workflow: behaviour.workflow });
          }
          break;
      }
    }
  }
  return { route, priority, hold, workflows, mergeGates, ignored };
}

export type LabelBehaviourMatch = Readonly<{
  ruleId: string;
  ruleName: string;
  label: string;
  behaviour: LabelBehaviour;
}>;

export function labelBehaviours(
  rules: readonly LabelRule[],
  labels: readonly string[],
): LabelBehaviourMatch[] {
  const matches: LabelBehaviourMatch[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const key = normalizeLabelName(rule.name);
    const label = labels.find((name) => normalizeLabelName(name) === key);
    if (label === undefined) continue;
    for (const behaviour of rule.behaviours) {
      matches.push({
        ruleId: rule.id,
        ruleName: rule.name,
        label,
        behaviour,
      });
    }
  }
  return matches;
}

export function checkLabelMergeGates(
  evaluation: LabelEvaluation,
): LabelMergeCheck {
  const failures = evaluation.mergeGates.filter(({ satisfied }) => !satisfied)
    .map(({ ruleId, ruleName, label }) => ({
      ruleId,
      ruleName,
      label,
      reason: "label_missing" as const,
    }));
  return { passed: failures.length === 0, failures };
}

export const LABEL_RULE_ITEM_KINDS = Object.freeze(
  ["task", "linked_issue"] as const,
);
export type LabelRuleItemKind = typeof LABEL_RULE_ITEM_KINDS[number];

export const LABEL_RULE_ACTION_KINDS = Object.freeze(
  [
    "ranked",
    "rank_cleared",
    "held",
    "resumed",
    "routed",
    "route_cleared",
    "workflow_triggered",
    "merge_gate_passed",
    "merge_gate_failed",
    "behaviour_ignored",
  ] as const,
);
export type LabelRuleActionKind = typeof LABEL_RULE_ACTION_KINDS[number];

export const LABEL_RULE_APPLIED_EVENT = "labelRule.applied";
const MAX_ITEM_REF_LENGTH = 300;
const MAX_ACTION_DETAIL_LENGTH = 200;

export const LabelRuleActionSchema = z.object({
  itemKind: z.enum(LABEL_RULE_ITEM_KINDS).describe(
    "What carries the label: a Bakery task or an issue or pull request from a linked repository.",
  ),
  itemRef: z.string().trim().min(1).max(MAX_ITEM_REF_LENGTH).describe(
    "Stable key of the labelled item: the task id, or the ticket source id and number joined by #.",
  ),
  action: z.enum(LABEL_RULE_ACTION_KINDS).describe(
    "What Bakery did because of the label: ranked or unranked the item, held or resumed it, routed it or cleared the route, started a workflow, passed or failed a merge gate, or ignored a gating behaviour.",
  ),
  ruleId: z.string().uuid().describe("The label rule that caused the action."),
  ruleName: LabelRuleNameSchema.describe(
    "The name of the rule that caused the action, as it was when the action ran.",
  ),
  label: LabelRuleNameSchema.describe(
    "The label as the item carried it when the action ran.",
  ),
  detail: z.string().max(MAX_ACTION_DETAIL_LENGTH).nullable().describe(
    "The rank, route target, workflow and its start outcome, or the reason a behaviour was ignored; null when the action needs no detail.",
  ),
}).strict().describe(
  "One action Bakery took because a label rule matched a label on an item, recorded in the run history.",
);
export type LabelRuleAction = z.infer<typeof LabelRuleActionSchema>;
