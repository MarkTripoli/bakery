import type { z } from "zod";
import {
  type ActionContext,
  ActionKind,
  ActionRegistry,
  assertRegisteredActions,
  HttpMethod,
} from "@bakery/contracts/action-registry";
import {
  assertImplementedActionRegistry,
  AutomationImplementedAction,
  automationImplementedActions,
  AutomationTriggerImplementedAction,
  automationTriggerImplementedActions,
} from "@bakery/contracts/implemented-actions";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "@bakery/contracts/contracts";
import { PostgresAuthorityRunner } from "../../auth/adapters/authority-postgres.ts";
import { createPostgresCommandRunner } from "../../../platform/command-replay.ts";
import type { PgDatabase } from "../../../platform/database.ts";
import type { InboundCall, InboundKind } from "./inbound.ts";
import { presentedSecret } from "./trigger-secret.ts";
import {
  createAutomation,
  createAutomationFiringsListHandler,
  createAutomationsListHandler,
  createAutomationVersion,
  createAutomationVersionsListHandler,
  getAutomation,
  runAutomation,
  updateAutomation,
} from "./postgres.ts";

export type AutomationsActionHandlers = {
  list: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<Automation>"]>>;
  get: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.IdPath>,
  ) => Promise<z.output<typeof contractSchemas.Automation>>;
  create: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.NamedDefinitionCreate>,
  ) => Promise<z.output<typeof contractSchemas.Automation>>;
  update: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AutomationUpdate>,
  ) => Promise<z.output<typeof contractSchemas.Automation>>;
  listVersions: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<AutomationVersion>"]>>;
  createVersion: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AutomationVersionCreate>,
  ) => Promise<z.output<typeof contractSchemas.AutomationVersion>>;
  listFirings: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.CursorQuery>,
  ) => Promise<z.output<typeof contractSchemas["Page<AutomationFiring>"]>>;
  run: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.ManualAutomationRun>,
  ) => Promise<z.output<typeof contractSchemas.Run>>;
};

export function createAutomationsHandlers(
  secret: string,
): AutomationsActionHandlers {
  return {
    list: createAutomationsListHandler(secret),
    get: getAutomation,
    create: createAutomation,
    update: updateAutomation,
    listVersions: createAutomationVersionsListHandler(secret),
    createVersion: createAutomationVersion,
    listFirings: createAutomationFiringsListHandler(secret),
    run: runAutomation as AutomationsActionHandlers["run"],
  };
}

export const AUTOMATION_TRIGGER_BODY_LIMIT_BYTES = 70_000;

export type AutomationTriggerHandlers = {
  callWebhook: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AutomationWebhookCall>,
  ) => Promise<z.output<typeof contractSchemas.Run>>;
  submitForm: (
    context: ActionContext,
    input: z.output<typeof contractSchemas.AutomationFormSubmit>,
  ) => Promise<z.output<typeof contractSchemas.Run>>;
};

export type AutomationTriggerStarter = (
  call: InboundCall,
) => Promise<unknown>;

function triggerHandler(kind: InboundKind, start: AutomationTriggerStarter) {
  return async (context: ActionContext, input: unknown) =>
    await start({
      automationId: context.params.id!,
      kind,
      secret: presentedSecret(context.request.headers.get("authorization")),
      idempotencyKey: context.request.headers.get("idempotency-key"),
      body: input,
    }) as z.output<typeof contractSchemas.Run>;
}

export function createAutomationTriggerHandlers(
  start: AutomationTriggerStarter,
): AutomationTriggerHandlers {
  return {
    callWebhook: triggerHandler("webhook", start),
    submitForm: triggerHandler("form", start),
  };
}

export function createAutomationTriggerActionRegistry(
  handlers: AutomationTriggerHandlers,
): ActionRegistry {
  const registry = new ActionRegistry();
  const policy = {
    type: ActionKind.Command,
    access: ActionAccess.Public,
  } as const;
  registry.register({
    name: AutomationTriggerImplementedAction.AutomationTriggersCallWebhook,
    method: HttpMethod.Post,
    path: "/v1/automation-triggers/:id/webhook",
    input: contractSchemas.AutomationWebhookCall,
    output: contractSchemas.Run,
    policy,
    requestMaxBytes: AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
    handler: handlers.callWebhook,
  });
  registry.register({
    name: AutomationTriggerImplementedAction.AutomationTriggersSubmitForm,
    method: HttpMethod.Post,
    path: "/v1/automation-triggers/:id/form",
    input: contractSchemas.AutomationFormSubmit,
    output: contractSchemas.Run,
    policy,
    requestMaxBytes: AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
    handler: handlers.submitForm,
  });
  assertRegisteredActions(registry);
  assertImplementedActionRegistry(
    registry,
    automationTriggerImplementedActions,
  );
  return registry;
}

export function createAutomationsActionRegistry(
  database: PgDatabase,
  handlers: AutomationsActionHandlers,
): ActionRegistry {
  const registry = new ActionRegistry(
    new PostgresAuthorityRunner(database),
    createPostgresCommandRunner(),
  );
  // Reading is for Developers, changing is for Admins, as for workflows.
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
    name: AutomationImplementedAction.AutomationsList,
    method: HttpMethod.Get,
    path: "/v1/automations",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<Automation>"],
    policy: queryPolicy,
    handler: handlers.list,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationsGet,
    method: HttpMethod.Get,
    path: "/v1/automations/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.Automation,
    policy: queryPolicy,
    handler: handlers.get,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationsCreate,
    method: HttpMethod.Post,
    path: "/v1/automations",
    input: contractSchemas.NamedDefinitionCreate,
    output: contractSchemas.Automation,
    policy: commandPolicy,
    handler: handlers.create,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationsUpdate,
    method: HttpMethod.Patch,
    path: "/v1/automations/:id",
    input: contractSchemas.AutomationUpdate,
    output: contractSchemas.Automation,
    policy: commandPolicy,
    handler: handlers.update,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationVersionsList,
    method: HttpMethod.Get,
    path: "/v1/automations/:id/versions",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<AutomationVersion>"],
    policy: queryPolicy,
    handler: handlers.listVersions,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationVersionsCreate,
    method: HttpMethod.Post,
    path: "/v1/automations/:id/versions",
    input: contractSchemas.AutomationVersionCreate,
    output: contractSchemas.AutomationVersion,
    policy: commandPolicy,
    handler: handlers.createVersion,
  });
  registry.register({
    name: AutomationImplementedAction.AutomationFiringsList,
    method: HttpMethod.Get,
    path: "/v1/automations/:id/firings",
    input: contractSchemas.CursorQuery,
    output: contractSchemas["Page<AutomationFiring>"],
    policy: queryPolicy,
    handler: handlers.listFirings,
  });

  registry.register({
    name: AutomationImplementedAction.AutomationsRun,
    method: HttpMethod.Post,
    path: "/v1/automations/:id/runs",
    input: contractSchemas.ManualAutomationRun,
    output: contractSchemas.Run,
    policy: commandPolicy,
    handler: handlers.run,
  });

  assertRegisteredActions(registry);
  assertImplementedActionRegistry(registry, automationImplementedActions);
  return registry;
}
