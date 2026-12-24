import { StandardError } from "@bakery/contracts/http";
import type {
  WorkflowActionSite,
  WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import {
  selectStepAgentVersion,
  spendLimitsEnforced,
  workflowActionCapabilities,
} from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  type FrozenStepAgent,
  resolveAgentVersionSelections,
} from "./agent-run-admission.ts";
import { canAnswerLiveTurn } from "../conversation/coordinator-harness.ts";
import { findTrustedPricingSnapshot } from "./budget.ts";
import { activeQuotaBlockEnd } from "../execution/quota-block.ts";

export const DEFAULT_AGENT_ROLES = ["writer", "reviewer"] as const;

export type DefaultAgentRole = typeof DEFAULT_AGENT_ROLES[number];

export type DefaultAgentReason = `default_${DefaultAgentRole}_agent_${
  | "unset"
  | "unusable"}`;

export type TurnedOffAgent = Readonly<{ id: string; name: string }>;

export type StoredDefaultAgents = Readonly<{
  writerAgentId: string | null;
  reviewerAgentId: string | null;
  answeringAgentId: string | null;
  version: number;
}>;

export async function readDefaultAgents(
  transaction: PgTransactionClient,
  organizationId: string,
  options: { readonly lock?: boolean } = {},
): Promise<StoredDefaultAgents | null> {
  const found = await transaction.query<StoredDefaultAgents>(
    `select writer_agent_id as "writerAgentId",
            reviewer_agent_id as "reviewerAgentId",
            answering_agent_id as "answeringAgentId", version
       from bakery.organization_agent_defaults
      where organization_id = $1${options.lock ? " for update" : ""}`,
    [organizationId],
  );
  return found.rows[0] ?? null;
}

export function defaultAgentId(
  stored: StoredDefaultAgents | null,
  role: DefaultAgentRole,
): string | null {
  return stored?.[`${role}AgentId`] ?? null;
}

export function answeringAgentId(
  stored: StoredDefaultAgents | null,
): string | null {
  return stored?.answeringAgentId ?? null;
}

export type DefaultAgentVerdict = Readonly<
  | {
    state: "ready";
    name: string;
    model: string | null;
    answersChat: boolean;
    agent: FrozenStepAgent;
  }
  | {
    state: "turned_off" | "cannot_run_model";
    name: string;
    model: null;
    answersChat: boolean;
  }
>;

export async function judgeDefaultAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  agentId: string,
  required: readonly string[] = ["model"],
): Promise<DefaultAgentVerdict | null> {
  const found = await transaction.query<
    { name: string; enabled: boolean; active_version_id: string | null }
  >(
    `select name, enabled, active_version_id from bakery.agent_definitions
      where organization_id = $1 and id = $2`,
    [organizationId, agentId],
  );
  const row = found.rows[0];
  if (!row) return null;
  const { name } = row;
  if (!row.enabled) {
    return { state: "turned_off", name, model: null, answersChat: false };
  }
  if (row.active_version_id === null) {
    return { state: "cannot_run_model", name, model: null, answersChat: false };
  }
  try {
    const resolved = await resolveAgentVersionSelections(
      transaction,
      organizationId,
      [{
        stepKey: "default",
        agentVersionId: row.active_version_id,
        required,
      }],
    );
    const agent = resolved["default"]!;
    const answersChat = canAnswerLiveTurn(agent.config.harness);
    const billing = agent.config.billing;
    if (
      (billing === undefined ||
        await findTrustedPricingSnapshot(transaction, billing) === null) &&
      await spendLimitsEnforced(transaction, organizationId)
    ) {
      return { state: "cannot_run_model", name, model: null, answersChat };
    }
    return {
      state: "ready",
      name,
      model: billing?.model ?? null,
      answersChat,
      agent,
    };
  } catch (error) {
    if (
      error instanceof StandardError &&
      (error.code === "STATE_CONFLICT" || error.code === "UNPROCESSABLE")
    ) {
      return {
        state: "cannot_run_model",
        name,
        model: null,
        answersChat: false,
      };
    }
    throw error;
  }
}

export type DefaultAgentSite = Readonly<{
  qualifiedId: string;
  role: DefaultAgentRole;
  required: readonly string[];
}>;

type WorkflowNode = WorkflowSemanticDocument["steps"][number];
type ActionNode = Extract<WorkflowNode, { kind: "action" }>;

function mapActionNodes(
  nodes: readonly WorkflowNode[],
  prefix: readonly string[],
  change: (node: ActionNode, qualifiedId: string) => ActionNode,
): WorkflowNode[] {
  return nodes.map((node): WorkflowNode => {
    const qualified = [...prefix, node.id];
    const within = (steps: readonly WorkflowNode[]) =>
      mapActionNodes(steps, qualified, change);
    switch (node.kind) {
      case "action":
        return change(node, qualified.join("."));
      case "sequence":
      case "forEach":
        return { ...node, steps: within(node.steps) };
      case "branch":
        return { ...node, then: within(node.then), else: within(node.else) };
      case "repeat":
        return {
          ...node,
          seed: node.seed.form === "sequence"
            ? { ...node.seed, steps: within(node.seed.steps) }
            : node.seed,
          steps: within(node.steps),
        };
      case "route":
        return {
          ...node,
          seats: node.seats.map((seat) => ({
            ...seat,
            step: change(seat.step, [...qualified, seat.step.id].join(".")),
          })),
        };
      case "parallel":
        return {
          ...node,
          lanes: node.lanes.map((lane) => ({
            ...lane,
            steps: mapActionNodes(
              lane.steps,
              [...qualified, lane.id],
              change,
            ),
          })),
        };
      default:
        return node;
    }
  });
}

export function sitesNeedingDefaultAgent(
  document: WorkflowSemanticDocument,
  sites: readonly WorkflowActionSite[],
  profileAgentBindings: Readonly<Record<string, string>> | undefined,
): readonly DefaultAgentSite[] {
  const nodes = new Map<string, ActionNode>();
  mapActionNodes(document.steps, [], (node, qualifiedId) => {
    nodes.set(qualifiedId, node);
    return node;
  });
  return sites.flatMap((site) => {
    const node = nodes.get(site.qualifiedId);
    const { source } = selectStepAgentVersion({
      action: site.action,
      stepAgentVersionId: node?.agentVersionId,
      workflowAgents: document.agents,
      profileAgentBindings,
    });
    const required = workflowActionCapabilities(site.action, site.requires);
    if (source !== "none" || !required.includes("model")) return [];
    const role: DefaultAgentRole = node?.role === "reviewer"
      ? "reviewer"
      : "writer";
    return [{ qualifiedId: site.qualifiedId, role, required }];
  });
}

export async function resolveDefaultAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  stored: StoredDefaultAgents | null,
  { role, required }: Pick<DefaultAgentSite, "role" | "required">,
): Promise<
  | { agent: FrozenStepAgent }
  | { reason: DefaultAgentReason; turnedOff?: TurnedOffAgent }
> {
  const agentId = defaultAgentId(stored, role);
  if (agentId === null) return { reason: `default_${role}_agent_unset` };
  const verdict = await judgeDefaultAgent(
    transaction,
    organizationId,
    agentId,
    required,
  );
  if (verdict?.state === "ready") return { agent: verdict.agent };
  const reason: DefaultAgentReason = `default_${role}_agent_unusable`;
  return verdict?.state === "turned_off"
    ? { reason, turnedOff: { id: agentId, name: verdict.name } }
    : { reason };
}

function overridableBySite(
  document: WorkflowSemanticDocument,
  nodes: ReadonlyMap<string, ActionNode>,
  site: WorkflowActionSite,
): boolean {
  const node = nodes.get(site.qualifiedId);
  const { source } = selectStepAgentVersion({
    action: site.action,
    stepAgentVersionId: node?.agentVersionId,
    workflowAgents: document.agents,
    profileAgentBindings: undefined,
  });
  return workflowActionCapabilities(site.action, site.requires)
    .includes("model") && node?.role !== "reviewer" && source === "none";
}

export function sitesTakingChosenAgent(
  document: WorkflowSemanticDocument,
  sites: readonly WorkflowActionSite[],
): readonly string[] {
  const nodes = new Map<string, ActionNode>();
  mapActionNodes(document.steps, [], (node, qualifiedId) => {
    nodes.set(qualifiedId, node);
    return node;
  });
  return sites
    .filter((site) => overridableBySite(document, nodes, site))
    .map((site) => site.qualifiedId);
}

const RESTART_CANDIDATE_LIMIT = 25;

export async function findQuotaRestartAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  runStepId: string,
): Promise<Readonly<{ agentId: string; model: string }> | null> {
  const stopped = (await transaction.query<
    { harness: string | null; model: string | null }
  >(
    `select agent_config->>'harness' as harness, billing->>'model' as model
       from bakery.jobs
      where organization_id = $1 and run_step_id = $2
      limit 1`,
    [organizationId, runStepId],
  )).rows[0];
  if (!stopped?.harness || !stopped.model) return null;
  let after: RestartCandidate | undefined;
  do {
    const page = await transaction.query<RestartCandidate>(
      `select definition.id, definition.name
         from bakery.agent_definitions definition
         join bakery.agent_versions version
           on version.organization_id = definition.organization_id
          and version.id = definition.active_version_id
        where definition.organization_id = $1 and definition.enabled
          and version.config->>'harness' = $2
          and version.config->'billing'->>'model' <> $3
          and ($4::text is null
            or (definition.name, definition.id) > ($4::text, $5::uuid))
        order by definition.name, definition.id
        limit $6`,
      [
        organizationId,
        stopped.harness,
        stopped.model,
        after?.name ?? null,
        after?.id ?? null,
        RESTART_CANDIDATE_LIMIT,
      ],
    );
    const candidates: RestartCandidate[] = page.rows;
    for (const { id } of candidates) {
      const model = await restartableModel(transaction, organizationId, id);
      if (model !== null) return { agentId: id, model };
    }
    after = candidates.length < RESTART_CANDIDATE_LIMIT
      ? undefined
      : candidates.at(-1);
  } while (after !== undefined);
  return null;
}

type RestartCandidate = Readonly<{ id: string; name: string }>;

async function restartableModel(
  transaction: PgTransactionClient,
  organizationId: string,
  agentId: string,
): Promise<string | null> {
  const verdict = await judgeDefaultAgent(transaction, organizationId, agentId);
  if (verdict?.state !== "ready") return null;
  const { harness, billing } = verdict.agent.config;
  if (billing === undefined) return null;
  const blockedUntil = await activeQuotaBlockEnd(transaction, {
    organizationId,
    agent: {
      harness,
      billingAccountId: billing.billingAccountId,
      model: billing.model,
    },
    now: new Date(),
  });
  return blockedUntil === null ? billing.model : null;
}

async function boundAgentIsQuotaBlocked(
  transaction: PgTransactionClient,
  organizationId: string,
  agentVersionId: string,
  harness: string,
): Promise<boolean> {
  let agent: FrozenStepAgent;
  try {
    const resolved = await resolveAgentVersionSelections(
      transaction,
      organizationId,
      [{ stepKey: "bound", agentVersionId, required: ["model"] }],
    );
    agent = resolved["bound"]!;
  } catch (error) {
    if (error instanceof StandardError) return false;
    throw error;
  }
  const { billing } = agent.config;
  if (agent.config.harness !== harness || billing === undefined) return false;
  return await activeQuotaBlockEnd(transaction, {
    organizationId,
    agent: {
      harness,
      billingAccountId: billing.billingAccountId,
      model: billing.model,
    },
    now: new Date(),
  }) !== null;
}

type ChosenAgentBinding = Readonly<{
  organizationId: string;
  document: WorkflowSemanticDocument;
  sites: readonly WorkflowActionSite[];
  agentId: string;
  profileAgentBindings: Readonly<Record<string, string>> | undefined;
  defaultAgentsApply: boolean;
}>;

async function reviewerAgentVersionId(
  transaction: PgTransactionClient,
  options: ChosenAgentBinding,
  node: ActionNode,
  site: WorkflowActionSite,
): Promise<string | null> {
  const { agentVersionId } = selectStepAgentVersion({
    action: site.action,
    stepAgentVersionId: node.agentVersionId,
    workflowAgents: options.document.agents,
    profileAgentBindings: options.profileAgentBindings,
  });
  if (agentVersionId !== null || !options.defaultAgentsApply) {
    return agentVersionId;
  }
  const resolved = await resolveDefaultAgent(
    transaction,
    options.organizationId,
    await readDefaultAgents(transaction, options.organizationId),
    {
      role: "reviewer",
      required: workflowActionCapabilities(site.action, site.requires),
    },
  );
  return "agent" in resolved ? resolved.agent.agentVersionId : null;
}

export async function bindChosenAgent(
  transaction: PgTransactionClient,
  options: ChosenAgentBinding,
): Promise<WorkflowSemanticDocument> {
  const nodes = new Map<string, ActionNode>();
  mapActionNodes(options.document.steps, [], (node, qualifiedId) => {
    nodes.set(qualifiedId, node);
    return node;
  });
  const judged = new Map<string, string>();
  let chosenHarness = "";
  const judgeFor = async (required: readonly string[]) => {
    const key = required.join(",");
    const known = judged.get(key);
    if (known !== undefined) return known;
    const verdict = await judgeDefaultAgent(
      transaction,
      options.organizationId,
      options.agentId,
      required,
    );
    if (verdict?.state !== "ready") {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "agent_unavailable" },
      });
    }
    judged.set(key, verdict.agent.agentVersionId);
    chosenHarness = verdict.agent.config.harness;
    return verdict.agent.agentVersionId;
  };
  await judgeFor(["model"]);
  const chosen = new Map<string, string>();
  for (const site of options.sites) {
    const required = workflowActionCapabilities(site.action, site.requires);
    const node = nodes.get(site.qualifiedId);
    const bound = node?.role === "reviewer"
      ? await reviewerAgentVersionId(transaction, options, node, site)
      : selectStepAgentVersion({
        action: site.action,
        stepAgentVersionId: node?.agentVersionId,
        workflowAgents: options.document.agents,
        profileAgentBindings: undefined,
      }).agentVersionId;
    const replacesBlockedAgent = bound !== null &&
      required.includes("model") &&
      await boundAgentIsQuotaBlocked(
        transaction,
        options.organizationId,
        bound,
        chosenHarness,
      );
    if (
      !replacesBlockedAgent &&
      !overridableBySite(options.document, nodes, site)
    ) continue;
    chosen.set(site.qualifiedId, await judgeFor(required));
  }
  if (chosen.size === 0) return options.document;
  return {
    ...options.document,
    steps: mapActionNodes(options.document.steps, [], (node, qualifiedId) => {
      const agentVersionId = chosen.get(qualifiedId);
      return agentVersionId === undefined ? node : { ...node, agentVersionId };
    }),
  };
}

export async function bindDefaultAgents(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    document: WorkflowSemanticDocument;
    sites: readonly WorkflowActionSite[];
    profileAgentBindings: Readonly<Record<string, string>> | undefined;
  },
): Promise<WorkflowSemanticDocument> {
  const needed = sitesNeedingDefaultAgent(
    options.document,
    options.sites,
    options.profileAgentBindings,
  );
  if (needed.length === 0) return options.document;
  const stored = await readDefaultAgents(transaction, options.organizationId);
  const chosen = new Map<string, string>();
  for (const site of needed) {
    const resolved = await resolveDefaultAgent(
      transaction,
      options.organizationId,
      stored,
      site,
    );
    if ("reason" in resolved) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: resolved.reason },
      });
    }
    chosen.set(site.qualifiedId, resolved.agent.agentVersionId);
  }
  return {
    ...options.document,
    steps: mapActionNodes(options.document.steps, [], (node, qualifiedId) => {
      const agentVersionId = chosen.get(qualifiedId);
      return agentVersionId === undefined ? node : { ...node, agentVersionId };
    }),
  };
}
