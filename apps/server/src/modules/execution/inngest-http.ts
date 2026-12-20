import type { BudgetRuntimeConfig, InngestRuntimeConfig } from "@bakery/config";
import type { EngineStepRunner } from "../workflow-adapter/engine-steps.ts";
import type { PgDatabase } from "@bakery/persistence";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { Inngest } from "inngest";
import { serve } from "inngest/hono";
import {
  createBakeryFixedWorkflow,
  createBakeryWorkflowRecovery,
} from "../workflow-adapter/bakery-postgres-store.ts";
import { readPlanHost } from "../delivery/plan-host.ts";
import { createFailingRunContextReader } from "../delivery/failing-run-context.ts";
import { readVerificationBrief } from "../delivery/verification-evidence.ts";
import { createBakeryBudgetRecovery } from "../work/budget-recovery.ts";
import { createMergeQueueWorkflow } from "../delivery/merge-queue.ts";
import { createDependencyReleaseWorkflow } from "../work/dependency-release-workflow.ts";
import { createEvaluationScoringWorkflow } from "../evaluations/scoring-workflow.ts";
import { createLaneDispatchWorkflow } from "../work/coordination-dispatch-workflow.ts";
import {
  createSkillImportRecovery,
  createSkillImportWorkflow,
  type SkillImportProcessHooks,
} from "../catalog/import-workflow.ts";
import type { SkillSourceAdapter } from "../catalog/source-adapters.ts";
import type { SkillFileStoreOperations } from "../catalog/storage.ts";
import { createIntegrationFactSweep } from "../integrations/fact-sweep.ts";
import { createIntegrationLifecycleSweep } from "../integrations/lifecycle-workflow.ts";
import {
  createIntegrationDiscoveryRecovery,
  createIntegrationDiscoveryWorkflow,
} from "../integrations/discovery-workflow.ts";
import { createIntegrationIntakeRetention } from "../integrations/intake-retention.ts";
import { createBlobUploadReaper } from "../knowledge/blob-upload-reaper.ts";
import {
  createSandboxReaper,
  registrySandboxDependencies,
} from "./sandbox-ledger.ts";
import { createStorageRetentionReaper } from "../knowledge/storage-retention-reaper.ts";
import {
  createStorageConnectionSyncWorkflow,
  createStorageExportWorkflow,
  defaultStorageConnections,
} from "../knowledge/storage-connections.ts";
import { createProviderProbeWorkflow } from "./provider-probe.ts";
import {
  createIntegrationIntakeRecovery,
  createIntegrationIntakeWorkflow,
} from "../integrations/intake-workflow.ts";
import { createIntegrationEventExport } from "../integrations/event-export-worker.ts";
import { createPostgresAuthorityPort } from "../catalog/authority-snapshot-postgres.ts";
import { createPinnedHttpsTransport } from "../integrations/event-export-transport.ts";
import { resolveHostAddresses } from "../integrations/event-export-resolver.ts";
import type { LocalReceiver } from "../integrations/destination-safety.ts";
import { createDestinationSecretReader } from "../integrations/event-export-secret.ts";
import type { ActiveIntegrationRegistry } from "../catalog/integration-gate.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
import {
  createTicketFactIndex,
  createTicketSourceReader,
} from "../integrations/ticket-reads.ts";
import {
  createTicketIntakeWorkflow,
  createTicketPollWorkflow,
} from "../work/ticket-workflows.ts";
import { createBatchSupervisorWorkflow } from "../work/batch-tick.ts";
import { createBatchCancelPort } from "../work/batch-cancel-port.ts";
import { createBatchStartPort } from "../work/batch-start-port.ts";
import type { TicketLabelWriter } from "../work/ticket-labels.ts";
import type { TicketStatusWriter } from "../work/ticket-statuses.ts";
import type { TicketNoteWriter } from "../work/ticket-notes.ts";
import { selectTicketSourceReader } from "../work/ticket-reader-selection.ts";
import { GITHUB_PROVIDER } from "../integrations/registry.ts";
import { createAuditRetentionFunction } from "../auth/audit/mod.ts";
import { createAutomationIntakeFunction } from "../workflows/automations/event-intake.ts";
import { createAutomationPromoteFunction } from "../workflows/automations/promote.ts";
import { createAutomationTickFunction } from "../workflows/automations/tick.ts";
import { createStartClockFunction } from "../workflows/start-clock.ts";
import {
  createRequestEmailFunction,
  type RequestEmailDependencies,
} from "../work/request-email.ts";
import {
  createRequestSlackFunction,
  type RequestSlackDependencies,
} from "../work/request-slack.ts";
import {
  createSlackInteractionRecovery,
  createSlackInteractionWorkflow,
} from "../integrations/slack-interactions.ts";
import {
  createSlackOutboundRecovery,
  createSlackOutboundWorkflow,
} from "../integrations/slack-outbound.ts";

import { createOutputArchiveWorkflow } from "./output-archive.ts";
import {
  type CoordinatorTurnExecutor,
  readCoordinatorEnv,
  readCoordinatorExecutor,
} from "../conversation/coordinator.ts";
import {
  createConversationTurnRecovery,
  createConversationTurnWorkflow,
} from "../conversation/turn-runtime.ts";

type ServeOptions = Parameters<typeof serve>[0];

/**
 * The GitHub client, AES key and the API's own token broker, so a
 * reconcile in a background function invalidates the tokens the API caches.
 */
export type IntegrationsBackgroundDependencies =
  & Omit<
    ReconcileDependencies,
    "database"
  >
  & {
    readonly registry?: ActiveIntegrationRegistry;
    readonly localReceiver?: LocalReceiver;
  };

type SkillImportDependencies = Readonly<{
  sourceAdapter: SkillSourceAdapter;
  skillFileStore: SkillFileStoreOperations;
  processHooks?: SkillImportProcessHooks;
}>;

/**
 * The ticket admission functions: a verified issue delivery and the five
 * minute poll. They share one live reader and fact index, and the server
 * budget policy, without which the fixed preset is never available.
 */
function createTicketAutomation(options: {
  client: Inngest;
  database: PgDatabase;
  budget?: BudgetRuntimeConfig;
  integrations: IntegrationsBackgroundDependencies;
  /** Writes the ticket status note; without it the poll keeps none. */
  noteWriter?: TicketNoteWriter;
  labelWriter?: TicketLabelWriter;
  statusWriter?: TicketStatusWriter;
}) {
  const deps = {
    client: options.client,
    database: options.database,
    // The same per-provider choice the HTTP app makes: one reader per provider
    // this build deploys, and a source whose provider has none fails closed.
    reader: selectTicketSourceReader(
      new Map([
        [
          GITHUB_PROVIDER,
          createTicketSourceReader({
            database: options.database,
            ...options.integrations,
          }),
        ],
      ]),
    ),
    factIndex: createTicketFactIndex(),
    budget: options.budget,
    noteWriter: options.noteWriter,
    labelWriter: options.labelWriter,
    statusWriter: options.statusWriter,
  };
  return [createTicketIntakeWorkflow(deps), createTicketPollWorkflow(deps)];
}

export function createDefaultInngestFunctions(options: {
  config: InngestRuntimeConfig;
  database: PgDatabase;
  client: Inngest;
  budget?: BudgetRuntimeConfig;
  skillImport?: SkillImportDependencies;
  /** GitHub integration lifecycle and intake; their functions register only when present. */
  integrations?: IntegrationsBackgroundDependencies;
  /** Writes the ticket status note on each poll; absent, the poll keeps none. */
  ticketNoteWriter?: TicketNoteWriter;
  ticketLabelWriter?: TicketLabelWriter;
  ticketStatusWriter?: TicketStatusWriter;
  /** Coordinator executor override; default is the worker executor outside the test environment (see `readCoordinatorExecutor`). */
  coordinatorExecutor?: CoordinatorTurnExecutor;
  /** Settles the steps a pack owns (delivery today); absent, they fail with a stable code. */
  engineSteps?: EngineStepRunner;
  storageLocalRoot?: string;
  storageBlobStore?: OrganizationBlobStore;
  requestEmail?: RequestEmailDependencies;
  requestSlack?: RequestSlackDependencies;
}): readonly unknown[] {
  const storage = defaultStorageConnections({
    storageLocalRoot: options.storageLocalRoot,
    ...(options.storageBlobStore === undefined
      ? {}
      : { blobStore: options.storageBlobStore }),
  });
  const coordinatorExecutor = options.coordinatorExecutor ??
    readCoordinatorExecutor(readCoordinatorEnv(), {
      database: options.database,
      budget: options.budget,
    });
  const failingRunContext = options.integrations === undefined
    ? undefined
    : createFailingRunContextReader({
      database: options.database,
      ...options.integrations,
    });
  return [
    createBakeryFixedWorkflow({
      client: options.client,
      database: options.database,
      maxAttempts: options.config.maxAttempts,
      waitMs: options.config.waitMs,
      jobCompletionTimeout: options.config.jobCompletionTimeout,
      engineRetries: options.config.engineRetries,
      budgetPolicy: options.budget,
      planHost: readPlanHost,
      verificationEvidence: readVerificationBrief,
      failingRunContext,
      engineSteps: options.engineSteps,
    }),
    createBakeryWorkflowRecovery({
      client: options.client,
      database: options.database,
      budgetPolicy: options.budget,
      planHost: readPlanHost,
      verificationEvidence: readVerificationBrief,
      failingRunContext,
      engineSteps: options.engineSteps,
    }),
    createBakeryBudgetRecovery({
      client: options.client,
      database: options.database,
    }),
    ...(options.skillImport
      ? [
        createSkillImportWorkflow({
          client: options.client,
          database: options.database,
          sourceAdapter: options.skillImport.sourceAdapter,
          skillFileStore: options.skillImport.skillFileStore,
          processHooks: options.skillImport.processHooks,
        }),
        createSkillImportRecovery({
          client: options.client,
          database: options.database,
        }),
      ]
      : []),
    createOutputArchiveWorkflow({
      client: options.client,
      database: options.database,
    }),
    createConversationTurnWorkflow({
      client: options.client,
      database: options.database,
      executor: coordinatorExecutor,
    }),
    createConversationTurnRecovery({
      client: options.client,
      database: options.database,
    }),
    ...(options.integrations
      ? [
        createIntegrationLifecycleSweep({
          client: options.client,
          database: options.database,
          ...options.integrations,
        }),
        createIntegrationDiscoveryWorkflow({
          client: options.client,
          database: options.database,
          ...options.integrations,
        }),
        createIntegrationDiscoveryRecovery({
          client: options.client,
          database: options.database,
        }),
        createIntegrationIntakeWorkflow({
          client: options.client,
          database: options.database,
          ...options.integrations,
        }),
        createIntegrationIntakeRecovery({
          client: options.client,
          database: options.database,
        }),
        createIntegrationIntakeRetention({
          client: options.client,
          database: options.database,
        }),
        ...(options.integrations.registry
          ? [
            createIntegrationEventExport({
              client: options.client,
              database: options.database,
              authority: createPostgresAuthorityPort(
                options.database,
                options.integrations.registry,
              ),
              registry: options.integrations.registry,
              transport: createPinnedHttpsTransport(),
              ...(options.integrations.localReceiver === undefined
                ? {}
                : { localReceiver: options.integrations.localReceiver }),
              resolve: resolveHostAddresses,
              secretFor: createDestinationSecretReader(
                options.database,
                options.integrations.secretsKey,
              ),
            }),
          ]
          : []),
        createBlobUploadReaper({
          client: options.client,
          database: options.database,
        }),
        createSandboxReaper({
          client: options.client,
          database: options.database,
          dependencies: registrySandboxDependencies(
            options.integrations.secretsKey,
          ),
        }),
        createStorageRetentionReaper({
          client: options.client,
          database: options.database,
        }),
        createStorageConnectionSyncWorkflow({
          client: options.client,
          database: options.database,
          storage,
        }),
        createStorageExportWorkflow({
          client: options.client,
          database: options.database,
          storage,
        }),
        createIntegrationFactSweep({
          client: options.client,
          database: options.database,
          ...options.integrations,
        }),
        createMergeQueueWorkflow({
          client: options.client,
          database: options.database,
          github: options.integrations.github,
          broker: options.integrations.broker,
        }),
        ...createTicketAutomation({
          client: options.client,
          database: options.database,
          budget: options.budget,
          integrations: options.integrations,
          noteWriter: options.ticketNoteWriter,
          labelWriter: options.ticketLabelWriter,
          statusWriter: options.ticketStatusWriter,
        }),
      ]
      : []),
    createAuditRetentionFunction({
      client: options.client,
      database: options.database,
    }),
    createProviderProbeWorkflow({
      client: options.client,
      database: options.database,
    }),
    createAutomationTickFunction({
      client: options.client,
      database: options.database,
    }),
    createAutomationPromoteFunction({
      client: options.client,
      database: options.database,
    }),
    createAutomationIntakeFunction({
      client: options.client,
      database: options.database,
    }),
    createDependencyReleaseWorkflow({
      client: options.client,
      database: options.database,
    }),
    createLaneDispatchWorkflow({
      client: options.client,
      database: options.database,
    }),
    createEvaluationScoringWorkflow({
      client: options.client,
      database: options.database,
      dispatch: { budgetPolicy: options.budget },
      ...(options.storageBlobStore === undefined
        ? {}
        : { blobStore: options.storageBlobStore }),
    }),
    createStartClockFunction({
      client: options.client,
      database: options.database,
    }),
    ...(options.requestEmail === undefined ? [] : [
      createRequestEmailFunction({
        ...options.requestEmail,
        client: options.client,
        database: options.database,
      }),
    ]),
    ...(options.requestSlack === undefined ? [] : [
      createRequestSlackFunction({
        ...options.requestSlack,
        client: options.client,
        database: options.database,
      }),
      createSlackInteractionWorkflow({
        ...options.requestSlack,
        client: options.client,
        database: options.database,
      }),
      createSlackInteractionRecovery({
        client: options.client,
        database: options.database,
      }),
      createSlackOutboundWorkflow({
        ...options.requestSlack,
        client: options.client,
        database: options.database,
      }),
      createSlackOutboundRecovery({
        client: options.client,
        database: options.database,
      }),
    ]),
    // The batch supervisor: a supervisor over ordinary requests, not an engine. It
    // starts an issue only through the existing admission, with the same live reader
    // and budget policy as the ticket functions, so it is wired where they are; with no
    // integrations a batch that must start an issue pauses with a named reason.
    createBatchSupervisorWorkflow({
      client: options.client,
      database: options.database,
      ports: {
        // A cancel needs no provider, so it is always wired.
        cancelRun: createBatchCancelPort({ database: options.database }),
        ...(options.integrations
          ? {
            startNext: createBatchStartPort({
              database: options.database,
              reader: selectTicketSourceReader(
                new Map([
                  [
                    GITHUB_PROVIDER,
                    createTicketSourceReader({
                      database: options.database,
                      ...options.integrations,
                    }),
                  ],
                ]),
              ),
              budget: options.budget,
            }),
          }
          : {}),
      },
    }),
  ];
}

async function bodyWithinLimit(
  request: Request,
  maxBodyBytes: number,
): Promise<boolean> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared < 0) return false;
    if (declared > maxBodyBytes) return false;
  }
  if (request.method === "GET" || request.method === "HEAD") return true;
  const reader = request.clone().body?.getReader();
  if (!reader) return true;
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return true;
      total += next.value.byteLength;
      if (total > maxBodyBytes) {
        void request.body?.cancel().catch(() => undefined);
        return false;
      }
    }
  } finally {
    // Never await cancellation of a tee branch: undici can leave it pending
    // for a chunked client that has not closed its upload stream.
    void reader.cancel().catch(() => undefined);
  }
}

export function createInngestHttpHandler(options: {
  config: InngestRuntimeConfig;
  database?: PgDatabase;
  client?: unknown;
  functions?: readonly unknown[];
  budget?: BudgetRuntimeConfig;
  skillImport?: SkillImportDependencies;
  integrations?: IntegrationsBackgroundDependencies;
  ticketNoteWriter?: TicketNoteWriter;
  ticketLabelWriter?: TicketLabelWriter;
  ticketStatusWriter?: TicketStatusWriter;
  engineSteps?: EngineStepRunner;
  storageLocalRoot?: string;
  storageBlobStore?: OrganizationBlobStore;
  requestEmail?: RequestEmailDependencies;
  requestSlack?: RequestSlackDependencies;
}): (context: unknown) => Promise<Response> {
  const client = (options.client ?? new Inngest({
    id: "bakery-server",
    baseUrl: options.config.baseUrl,
    signingKey: options.config.signingKey.trim(),
    eventKey: options.config.eventKey.trim(),
    isDev: false,
  })) as Inngest;
  const functions = (options.functions ??
    (options.database
      ? createDefaultInngestFunctions({
        config: options.config,
        database: options.database,
        client,
        budget: options.budget,
        skillImport: options.skillImport,
        integrations: options.integrations,
        ticketNoteWriter: options.ticketNoteWriter,
        ticketLabelWriter: options.ticketLabelWriter,
        ticketStatusWriter: options.ticketStatusWriter,
        engineSteps: options.engineSteps,
        storageLocalRoot: options.storageLocalRoot,
        storageBlobStore: options.storageBlobStore,
        requestEmail: options.requestEmail,
        requestSlack: options.requestSlack,
      })
      : [])) as ServeOptions["functions"];
  const officialHandler = serve({
    client,
    functions,
    serveOrigin: options.config.serveOrigin,
    enableUnauthedSync: false,
  });
  type OfficialContext = Parameters<typeof officialHandler>[0];
  return async (context: unknown) => {
    const officialContext = context as OfficialContext;
    if (
      !await bodyWithinLimit(
        officialContext.req.raw,
        options.config.maxBodyBytes,
      )
    ) {
      return Response.json(
        { error: "BODY_TOO_LARGE" },
        { status: 413 },
      );
    }
    return await officialHandler(officialContext);
  };
}
