import type { z } from "zod";
import {
  type ActionContext,
  ActionKind,
  ActionRegistry,
  assertRegisteredActions,
  HttpMethod,
} from "@bakery/contracts/action-registry";
import {
  AgentImplementedAction,
  agentImplementedActions,
  assertImplementedActionRegistry,
} from "@bakery/contracts/implemented-actions";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "@bakery/contracts/contracts";
import { PostgresAuthorityRunner } from "../auth/adapters/authority-postgres.ts";
import { createPostgresCommandRunner } from "../../platform/command-replay.ts";
import type { PgDatabase } from "../../platform/database.ts";

export type AgentsActionHandlers = {
  listAgents: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<AgentDefinition>"]>>;
  getAgent: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefinition>>;
  listDefaultOptions: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<AgentDefaultChoice>"]>>;
  getDefaults: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.Empty>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefaults>>;
  putDefaults: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AgentDefaultsPut>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefaults>>;
  getSpendSettings: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.Empty>,
  ) => Promise<z.output<typeof contractSchemas.SpendSettings>>;
  putSpendSettings: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.SpendSettingsPut>,
  ) => Promise<z.output<typeof contractSchemas.SpendSettings>>;
  getAccountSwitchingRules: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.Empty>,
  ) => Promise<z.output<typeof contractSchemas.AccountSwitchingRules>>;
  putAccountSwitchingRules: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AccountSwitchingRulesPut>,
  ) => Promise<z.output<typeof contractSchemas.AccountSwitchingRules>>;
  listLabelRules: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<LabelRule>"]>>;
  getLabelRule: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.LabelRule>>;
  createLabelRule: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.LabelRuleCreate>,
  ) => Promise<z.output<typeof contractSchemas.LabelRule>>;
  updateLabelRule: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.LabelRuleUpdate>,
  ) => Promise<z.output<typeof contractSchemas.LabelRule>>;
  createAgent: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.NamedDefinitionCreate>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefinition>>;
  updateAgent: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.DefinitionUpdate>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefinition>>;
  activateVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AgentVersionActivate>,
  ) => Promise<z.output<typeof contractSchemas.AgentDefinition>>;
  createVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AgentVersionCreate>,
  ) => Promise<z.output<typeof contractSchemas.AgentVersion>>;
  listVersions: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<AgentVersion>"]>>;
};

export function createAgentsActionRegistry(
  database: PgDatabase,
  handlers: AgentsActionHandlers,
): ActionRegistry {
  const registry = new ActionRegistry(
    new PostgresAuthorityRunner(database),
    createPostgresCommandRunner(),
  );
  const queryPolicy = {
    type: ActionKind.Query,
    access: ActionAccess.Developer,
    organizationContext: OrganizationContextPolicy.RequiredAuthenticatedContext,
  } as const;
  const commandPolicy = {
    ...queryPolicy,
    type: ActionKind.Command,
    access: ActionAccess.Admin,
  } as const;

  registry.register({
    name: AgentImplementedAction.AgentsList,
    method: HttpMethod.Get,
    path: "/v1/agents",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<AgentDefinition>"],
    policy: queryPolicy,
    handler: handlers.listAgents,
  });
  registry.register({
    name: AgentImplementedAction.AgentsGet,
    method: HttpMethod.Get,
    path: "/v1/agents/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.AgentDefinition,
    policy: queryPolicy,
    handler: handlers.getAgent,
  });
  registry.register({
    name: AgentImplementedAction.AgentsCreate,
    method: HttpMethod.Post,
    path: "/v1/agents",
    input: contractSchemas.NamedDefinitionCreate,
    output: contractSchemas.AgentDefinition,
    policy: commandPolicy,
    handler: handlers.createAgent,
  });
  registry.register({
    name: AgentImplementedAction.AgentsUpdate,
    method: HttpMethod.Patch,
    path: "/v1/agents/:id",
    input: contractSchemas.DefinitionUpdate,
    output: contractSchemas.AgentDefinition,
    policy: commandPolicy,
    handler: handlers.updateAgent,
  });
  registry.register({
    name: AgentImplementedAction.AgentsActivateVersion,
    method: HttpMethod.Post,
    path: "/v1/agents/:id/activations",
    input: contractSchemas.AgentVersionActivate,
    output: contractSchemas.AgentDefinition,
    policy: commandPolicy,
    explicitIdempotency: "key-and-if-match",
    successStatus: 200,
    handler: handlers.activateVersion,
  });
  registry.register({
    name: AgentImplementedAction.AgentVersionsCreate,
    method: HttpMethod.Post,
    path: "/v1/agents/:id/versions",
    input: contractSchemas.AgentVersionCreate,
    output: contractSchemas.AgentVersion,
    policy: commandPolicy,
    handler: handlers.createVersion,
  });
  registry.register({
    name: AgentImplementedAction.AgentVersionsList,
    method: HttpMethod.Get,
    path: "/v1/agents/:id/versions",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<AgentVersion>"],
    policy: queryPolicy,
    handler: handlers.listVersions,
  });

  registry.register({
    name: AgentImplementedAction.AgentDefaultsListOptions,
    method: HttpMethod.Get,
    path: "/v1/agent-defaults/options",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<AgentDefaultChoice>"],
    policy: queryPolicy,
    handler: handlers.listDefaultOptions,
  });
  registry.register({
    name: AgentImplementedAction.AgentDefaultsGet,
    method: HttpMethod.Get,
    path: "/v1/agent-defaults",
    input: contractSchemas.Empty,
    output: contractSchemas.AgentDefaults,
    policy: queryPolicy,
    handler: handlers.getDefaults,
  });
  registry.register({
    name: AgentImplementedAction.AgentDefaultsPut,
    method: HttpMethod.Put,
    path: "/v1/agent-defaults",
    input: contractSchemas.AgentDefaultsPut,
    output: contractSchemas.AgentDefaults,
    policy: commandPolicy,
    explicitIdempotency: "key",
    handler: handlers.putDefaults,
  });

  registry.register({
    name: AgentImplementedAction.SpendSettingsGet,
    method: HttpMethod.Get,
    path: "/v1/spend-settings",
    input: contractSchemas.Empty,
    output: contractSchemas.SpendSettings,
    policy: queryPolicy,
    handler: handlers.getSpendSettings,
  });
  registry.register({
    name: AgentImplementedAction.SpendSettingsPut,
    method: HttpMethod.Put,
    path: "/v1/spend-settings",
    input: contractSchemas.SpendSettingsPut,
    output: contractSchemas.SpendSettings,
    policy: commandPolicy,
    explicitIdempotency: "key",
    handler: handlers.putSpendSettings,
  });
  registry.register({
    name: AgentImplementedAction.AccountSwitchingRulesGet,
    method: HttpMethod.Get,
    path: "/v1/account-switching-rules",
    input: contractSchemas.Empty,
    output: contractSchemas.AccountSwitchingRules,
    policy: queryPolicy,
    handler: handlers.getAccountSwitchingRules,
  });
  registry.register({
    name: AgentImplementedAction.AccountSwitchingRulesPut,
    method: HttpMethod.Put,
    path: "/v1/account-switching-rules",
    input: contractSchemas.AccountSwitchingRulesPut,
    output: contractSchemas.AccountSwitchingRules,
    policy: commandPolicy,
    explicitIdempotency: "key",
    handler: handlers.putAccountSwitchingRules,
  });
  const adminQueryPolicy = { ...queryPolicy, access: ActionAccess.Admin };
  registry.register({
    name: AgentImplementedAction.LabelRulesList,
    method: HttpMethod.Get,
    path: "/v1/label-rules",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<LabelRule>"],
    policy: adminQueryPolicy,
    handler: handlers.listLabelRules,
  });
  registry.register({
    name: AgentImplementedAction.LabelRulesGet,
    method: HttpMethod.Get,
    path: "/v1/label-rules/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.LabelRule,
    policy: adminQueryPolicy,
    handler: handlers.getLabelRule,
  });
  registry.register({
    name: AgentImplementedAction.LabelRulesCreate,
    method: HttpMethod.Post,
    path: "/v1/label-rules",
    input: contractSchemas.LabelRuleCreate,
    output: contractSchemas.LabelRule,
    policy: commandPolicy,
    handler: handlers.createLabelRule,
  });
  registry.register({
    name: AgentImplementedAction.LabelRulesUpdate,
    method: HttpMethod.Patch,
    path: "/v1/label-rules/:id",
    input: contractSchemas.LabelRuleUpdate,
    output: contractSchemas.LabelRule,
    policy: commandPolicy,
    handler: handlers.updateLabelRule,
  });

  assertRegisteredActions(registry);
  assertImplementedActionRegistry(registry, agentImplementedActions);
  return registry;
}
