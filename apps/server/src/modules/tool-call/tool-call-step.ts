import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type {
  ActiveIntegrationRegistry,
  AuthoritySnapshotPort,
  ProviderRequestPort,
} from "../catalog/integration-gate.ts";
import { invokeIntegration } from "../catalog/integration-invoke.ts";
import {
  createEffectExecutor,
  type EffectExecutorDeps,
} from "../effects/index.ts";
import { providerMessageOf } from "../effects/schema.ts";
import { type McpAsyncForm, parseMcpAsyncForm } from "../mcp/async-form.ts";
import { createMcpEffectPort, mcpWriteFailure } from "../mcp/effect-port.ts";
import { providerFailureClass } from "../catalog/integration-provider-outcome.ts";
import { invokeMcpTool, type McpInvokeDeps } from "../mcp/invoke.ts";
import {
  McpToolCallError,
  type McpToolCallFailure,
} from "../mcp/tool-transport.ts";
import { toRunEnvironment } from "../work/run-environment.ts";
import {
  connectionInvokeDeps,
  toConnectionInvokeResponse,
} from "../integrations/invoke.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import type { ReturnedFileLimits } from "@bakery/config";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import {
  createFileHold,
  DEFAULT_RETURNED_FILE_LIMITS,
  liftingTransport,
  readReturnedFile,
  saveReturnedFile,
  splitReturnedFile,
  withoutServerFileMarker,
} from "./returned-file.ts";
import { reportedToolCostMicroUsd } from "../work/budget.ts";
import { type FileRefusal, refusedFile } from "../execution/refused-file.ts";

/**
 * The `tool.call` step (#435, docs/technical-design/25-one-engine.md 15.4): one
 * deterministic call of one pinned tool on a connection, with no agent. The
 * engine settles it in its own admission, as it settles a delivery step, so no
 * worker host is involved and the call runs as the person who started the run.
 *
 * One effect key runs end to end: the step key `<runId>:<stepKey>:<iteration>`
 * names the send to the effect ledger, so a step replayed after a crash finds
 * its own effect and reconciles it instead of sending twice. A read returns at
 * once. A write completes the step only when its effect is confirmed; while the
 * outcome is not known the step stays pending and is looked at again, and an
 * effect that failed fails the step with a fixed code. Nothing here retries a
 * send itself.
 *
 * A connection is one of two kinds. A native integration connection is called
 * through the integration door. An MCP server connection is called through the
 * pinned-tool door (`runMcp`): a read directly, a write through the effect ledger
 * (`runMcpWrite`). Neither kind is ever sent through the other's door.
 */

/** The kind a connection id resolves to, or null when the organization has no such connection. */
export type ToolConnectionKind = "integration" | "mcp";

export type ToolCallStepDeps = Readonly<{
  database: PgDatabase;
  registry: ActiveIntegrationRegistry;
  providerRequests: ProviderRequestPort;
  /** Reads authority from here instead of the database. For tests that fake the authority. */
  snapshots?: AuthoritySnapshotPort;
  /** Lease, deadline and generation bounds of the effect ledger; the defaults unless a test narrows them. */
  effects?: Partial<
    Pick<
      EffectExecutorDeps,
      "leaseSeconds" | "deadlineMs" | "maxDispatchGenerations"
    >
  >;
  /**
   * What calls an MCP tool: the pinned-state port and the transport that sends the
   * call. Absent, an MCP connection is refused by name.
   */
  mcp?: McpInvokeDeps;
  /** Finds which kind of connection an id names. Defaults to the connection tables. */
  connectionKind?: (
    organizationId: string,
    connectionId: string,
  ) => Promise<ToolConnectionKind | null>;
  blobStore?: OrganizationBlobStore;
  returnedFile?: ReturnedFileLimits;
  fileFetch?: typeof fetch;
  sendState?: ToolCallSendState;
}>;

export const TOOL_CALL_ACTION = "tool.call";

/** The idempotency key of one step: the step's own identity, stricter than any author-supplied key. */
export function toolCallEffectKey(
  request: Readonly<
    { runId: string; stepKey: string; iteration: number; retries?: number }
  >,
): string {
  const base = `${request.runId}:${request.stepKey}:${request.iteration}`;
  return request.retries === undefined || request.retries === 0
    ? base
    : `${base}:retry${request.retries}`;
}

export const TOOL_CALL_FAILURES = [
  "TOOL_CALL_ACTION_UNKNOWN",
  "TOOL_CALL_INPUT_INVALID",
  "TOOL_CALL_CONNECTION_NOT_FOUND",
  "TOOL_CALL_MCP_UNAVAILABLE",
  "TOOL_CALL_MCP_NOT_PINNED",
  "TOOL_CALL_MCP_CLASSIFICATION_STALE",
  "TOOL_CALL_MCP_OFFLINE",
  "TOOL_CALL_MCP_HANDSHAKE_FAILED",
  "TOOL_CALL_MCP_STEP_UNKNOWN",
  "TOOL_CALL_MCP_RECONCILE_UNPINNED",
  "TOOL_CALL_MCP_ASYNC_UNPINNED",
  "TOOL_CALL_MCP_REFUSED",
  "TOOL_CALL_MCP_CREDENTIAL_REVOKED",
  "TOOL_CALL_ARGUMENTS_REFUSED",
  "TOOL_CALL_REFUSED",
  "TOOL_CALL_PROVIDER_FAILED",
  "TOOL_CALL_FILE_MISSING",
  "TOOL_CALL_FILE_REFUSED_SHAPE",
  "TOOL_CALL_FILE_PROBE_REFUSED",
  "TOOL_CALL_FILE_REFUSED",
] as const;

export type ToolCallFailure = typeof TOOL_CALL_FAILURES[number];

export function toolCallFailed(
  failure: ToolCallFailure,
  message: string,
  detail?: string,
): EngineStepResult {
  const code = detail === undefined
    ? failure
    : `${failure}_${detail.toUpperCase()}`;
  return { kind: "failed", code, message };
}

export function settleToolCallFailure(
  result: EngineStepResult,
  sent: boolean,
): EngineStepResult {
  return result.kind === "failed" ? { ...result, freesHold: !sent } : result;
}

export function mcpCallFailed(reason: McpToolCallFailure): EngineStepResult {
  const code = `TOOL_CALL_MCP_${reason.toUpperCase()}`;
  return {
    kind: "failed",
    code,
    message: "The MCP server did not give a usable answer.",
  };
}

function providerFailed(error: StandardError): EngineStepResult {
  const failed = toolCallFailed(
    "TOOL_CALL_PROVIDER_FAILED",
    "The service did not finish the request.",
    refusalCode(error),
  );
  return providerFailureClass(error)?.kind === "rejected"
    ? refusedByProvider(failed, null)
    : failed;
}

const DEFINITE_EFFECT_FAILURES: ReadonlySet<string> = new Set([
  "provider_rejected",
  "async_poll_failed",
]);

export function refusedByProvider(
  result: EngineStepResult,
  reported: unknown,
): EngineStepResult {
  return result.kind === "failed"
    ? { ...result, providerRefused: { reported } }
    : result;
}

function effectFailed(
  effect: Readonly<{ failureCode: string | null; safeResult: unknown }>,
  message: string,
): EngineStepResult {
  const failed = toolCallEffectFailed(message);
  return effect.failureCode !== null &&
      DEFINITE_EFFECT_FAILURES.has(effect.failureCode)
    ? refusedByProvider(failed, effect.safeResult)
    : failed;
}

export function fileFailureAfterSend(
  failed: EngineStepResult,
  answer: unknown,
): EngineStepResult {
  return reportedToolCostMicroUsd(answer) === null
    ? failed
    : refusedByProvider(failed, answer);
}

export function toolCallEffectFailed(message: string): EngineStepResult {
  return { kind: "failed", code: "TOOL_CALL_EFFECT_FAILED", message };
}

/** The reason a refusal carries, when it is a fixed lower-case token; otherwise the error code. */
function refusalCode(error: StandardError): string {
  const reason = error.params?.reason;
  return typeof reason === "string" && /^[a-z_]+$/.test(reason)
    ? reason
    : String(error.code).toLowerCase();
}

function postgresConnectionKind(
  database: PgDatabase,
): NonNullable<ToolCallStepDeps["connectionKind"]> {
  return (organizationId, connectionId) =>
    withPgTransaction(database, async (transaction) => {
      const integration = await transaction.query(
        `select 1 from bakery.integration_connections
          where organization_id = $1 and id = $2`,
        [organizationId, connectionId],
      );
      if (integration.rows.length > 0) return "integration" as const;
      const mcp = await transaction.query(
        `select 1 from bakery.mcp_connections
          where organization_id = $1 and id = $2`,
        [organizationId, connectionId],
      );
      return mcp.rows.length > 0 ? "mcp" as const : null;
    });
}

function actionResultSchema(): { parse(value: unknown): unknown } {
  const schema = (contractSchemas as unknown as Record<
    string,
    { parse(value: unknown): unknown } | undefined
  >).ActionResult;
  if (schema === undefined) throw new StandardError({ code: "INTERNAL" });
  return schema;
}

const SENT_AT = "toolCallSentAt";

export type ToolCallSendState = Readonly<{
  markStep(request: EngineStepRequest): Promise<void>;
  markStepId(organizationId: string, runStepId: string): Promise<void>;
  wasSent(request: EngineStepRequest): Promise<boolean>;
  credentialRevoked(
    organizationId: string,
    connectionId: string,
  ): Promise<boolean>;
}>;

export function postgresToolCallSendState(
  database: PgDatabase,
): ToolCallSendState {
  const stamp =
    `dispatch = coalesce(dispatch, '{}'::jsonb) || jsonb_build_object('${SENT_AT}', clock_timestamp())`;
  return {
    async markStep(request: EngineStepRequest): Promise<void> {
      await withPgTransaction(database, async (tx) => {
        await tx.query(
          `update bakery.run_steps set ${stamp}
            where organization_id = $1 and run_id = $2 and step_key = $3
              and iteration = $4
              and not coalesce(dispatch ? '${SENT_AT}', false)`,
          [
            request.organizationId,
            request.runId,
            request.stepKey,
            request.iteration,
          ],
        );
      });
    },
    async markStepId(organizationId: string, runStepId: string): Promise<void> {
      await withPgTransaction(database, async (tx) => {
        await tx.query(
          `update bakery.run_steps set ${stamp}
            where organization_id = $1 and id = $2
              and not coalesce(dispatch ? '${SENT_AT}', false)`,
          [organizationId, runStepId],
        );
      });
    },
    async wasSent(request: EngineStepRequest): Promise<boolean> {
      return await withPgTransaction(database, async (tx) => {
        const found = await tx.query<{ sent: boolean }>(
          `select coalesce(dispatch ? '${SENT_AT}', false) as sent
             from bakery.run_steps
            where organization_id = $1 and run_id = $2 and step_key = $3
              and iteration = $4`,
          [
            request.organizationId,
            request.runId,
            request.stepKey,
            request.iteration,
          ],
        );
        return found.rows[0]?.sent === true;
      });
    },
    credentialRevoked: (organizationId, connectionId) =>
      withPgTransaction(database, async (tx) => {
        const found = await tx.query(
          `select 1 from bakery.mcp_connections connection
         join bakery.secrets secret
           on secret.organization_id = connection.organization_id
          and secret.id = connection.secret_id
        where connection.organization_id = $1 and connection.id = $2
          and secret.revoked_at is not null`,
          [organizationId, connectionId],
        );
        return found.rows.length > 0;
      }),
  };
}

export function createToolCallStepRunner(
  deps: ToolCallStepDeps,
): EngineStepRunner {
  const sends = deps.sendState ?? postgresToolCallSendState(deps.database);
  const connection = connectionInvokeDeps(deps.registry, deps.providerRequests);
  const kindOf = deps.connectionKind ?? postgresConnectionKind(deps.database);
  const fileLimits = deps.returnedFile ?? DEFAULT_RETURNED_FILE_LIMITS;
  const fileHold = createFileHold(deps.blobStore);
  const mcpDeps = deps.mcp === undefined ? undefined : {
    ...deps.mcp,
    transport: liftingTransport(deps.mcp.transport, fileLimits, fileHold),
  };
  // The ledger that carries a write to an MCP tool: the same executor an
  // integration write uses, with the MCP port beside the integration registry.
  const mcpExecutor = mcpDeps === undefined ? undefined : createEffectExecutor({
    database: deps.database,
    registry: deps.registry,
    snapshotsFor: connection.snapshotsFor,
    providerRequests: deps.providerRequests,
    mcp: createMcpEffectPort({
      database: deps.database,
      mcp: mcpDeps,
      onSend: async (effect) => {
        if (effect.runStepId !== null) {
          await sends.markStepId(effect.organizationId, effect.runStepId);
        }
      },
    }),
    ...deps.effects,
  });

  /**
   * A tool on an MCP connection. The step must have been pinned at publish (the
   * version's binding names the connection, the snapshot digest and this tool);
   * the call goes through the pinned-tool door, which re-checks the grant, the
   * connection and drift, validates the arguments against the pinned schema and
   * sends through the server's broker.
   *
   * A tool an Admin classified as a read is sent directly. Every other tool is a
   * write (a tool with no classification runs at most once) and goes through the
   * effect ledger under the step's one effect key, so a crash or a second look
   * finds the same effect and never sends it twice. Nothing is sent against a
   * classification made for another snapshot than the step pinned.
   */
  async function runMcp(
    request: EngineStepRequest,
    input: { connectionId: string; tool: string; arguments: unknown },
  ): Promise<EngineStepResult> {
    const result = await sendMcp(request, input);
    if (
      result.kind !== "failed" || await sends.wasSent(request) ||
      !(await sends.credentialRevoked(
        request.organizationId,
        input.connectionId,
      ))
    ) return result;
    return toolCallFailed(
      "TOOL_CALL_MCP_CREDENTIAL_REVOKED",
      "The connection's credential was revoked, so the call was not sent.",
    );
  }

  async function sendMcp(
    request: EngineStepRequest,
    input: { connectionId: string; tool: string; arguments: unknown },
  ): Promise<EngineStepResult> {
    if (mcpDeps === undefined) {
      return toolCallFailed(
        "TOOL_CALL_MCP_UNAVAILABLE",
        "This server has no MCP tool broker configured.",
      );
    }
    if (
      input.arguments === null || typeof input.arguments !== "object" ||
      Array.isArray(input.arguments)
    ) {
      return toolCallFailed(
        "TOOL_CALL_INPUT_INVALID",
        "An MCP tool call takes its arguments as an object.",
      );
    }
    // The binding is keyed by the step's id from the root; the run's step key
    // also carries an @n for every enclosing repeat round.
    const stepKey = request.stepKey.replace(/@\d+/g, "");
    const facts = await withPgTransaction(deps.database, async (tx) => {
      const run = await tx.query<
        { workflow_version_id: string | null; environment: string }
      >(
        `select workflow_version_id, environment from bakery.workflow_runs
          where organization_id = $1 and id = $2`,
        [request.organizationId, request.runId],
      );
      const versionId = run.rows[0]?.workflow_version_id ?? null;
      if (versionId === null) return null;
      const environment = toRunEnvironment(run.rows[0]?.environment);
      const pin = await tx.query<
        { digest: string; allowed: unknown; async_form: unknown }
      >(
        `select mcp_snapshot_digest as digest,
                allowed_operations as allowed,
                mcp_async_form as async_form
           from bakery.capability_bindings
          where organization_id = $1 and workflow_version_id = $2
            and step_key = $3 and mcp_connection_id = $4
          limit 1`,
        [request.organizationId, versionId, stepKey, input.connectionId],
      );
      if (pin.rows[0] === undefined) return null;
      const effect = await tx.query<{
        effect_class: string;
        effect_key_argument: string | null;
        paired_read_tool: string | null;
        digest: string;
      }>(
        `select effect_class, effect_key_argument, paired_read_tool,
                snapshot_digest as digest
           from bakery.mcp_tool_classifications
          where organization_id = $1 and connection_id = $2 and tool_name = $3`,
        [request.organizationId, input.connectionId, input.tool],
      );
      const step = await tx.query<{ id: string }>(
        `select id from bakery.run_steps
          where organization_id = $1 and run_id = $2 and step_key = $3
            and iteration = $4`,
        [
          request.organizationId,
          request.runId,
          request.stepKey,
          request.iteration,
        ],
      );
      return {
        versionId,
        environment,
        pinnedDigest: pin.rows[0].digest,
        allowed: Array.isArray(pin.rows[0].allowed)
          ? pin.rows[0].allowed as unknown[]
          : [],
        asyncForm: parseMcpAsyncForm(pin.rows[0].async_form),
        effectClass: effect.rows[0]?.effect_class ?? null,
        keyArgument: effect.rows[0]?.effect_key_argument ?? null,
        pairedRead: effect.rows[0]?.paired_read_tool ?? null,
        classifiedAgainst: effect.rows[0]?.digest ?? null,
        runStepId: step.rows[0]?.id ?? null,
      };
    });
    if (facts === null) {
      return toolCallFailed(
        "TOOL_CALL_MCP_NOT_PINNED",
        "This step was not pinned to an MCP tool when its version was published.",
      );
    }
    if (
      facts.classifiedAgainst !== null &&
      facts.classifiedAgainst !== facts.pinnedDigest
    ) {
      return toolCallFailed(
        "TOOL_CALL_MCP_CLASSIFICATION_STALE",
        "The tool was classified against a different snapshot than the step pinned.",
      );
    }
    // An offline run may reach nothing outside (#427), so no tool of an MCP
    // server is sent from it, read or write.
    if (facts.environment !== "live") {
      return toolCallFailed(
        "TOOL_CALL_MCP_OFFLINE",
        "This run is offline, so it cannot call a tool on an MCP server.",
      );
    }
    const asArguments = input.arguments as Record<string, unknown>;
    if (facts.effectClass !== "read") {
      return await runMcpWrite(request, input.connectionId, input.tool, {
        arguments: asArguments,
        pinnedDigest: facts.pinnedDigest,
        effectClass: facts.effectClass,
        keyArgument: facts.keyArgument,
        pairedRead: facts.pairedRead,
        allowed: facts.allowed,
        runStepId: facts.runStepId,
        asyncForm: facts.asyncForm,
      });
    }
    try {
      const result = await invokeMcpTool(mcpDeps, {
        organizationId: request.organizationId,
        actorRef: request.requestedBy,
        connectionId: input.connectionId,
        toolName: input.tool,
        pinnedDigest: facts.pinnedDigest,
        arguments: asArguments,
        hostId: null,
        workflowVersionId: facts.versionId,
        stepKey,
        startedByPrincipalId: request.requestedBy,
        onSend: () => sends.markStep(request),
      });
      return {
        kind: "completed",
        output: actionResultSchema().parse({
          accepted: true,
          operation: result.toolName,
          externalEffectId: null,
          result: result.output ?? null,
        }),
      };
    } catch (error) {
      if (error instanceof McpToolCallError) {
        const failed = mcpCallFailed(error.reason);
        return mcpWriteFailure(error).kind === "rejected"
          ? refusedByProvider(failed, { costUsd: error.providerCostUsd })
          : failed;
      }
      if (!(error instanceof StandardError)) throw error;
      if (await sends.wasSent(request)) return providerFailed(error);
      return toolCallFailed(
        "TOOL_CALL_MCP_REFUSED",
        "The call was refused before anything was sent.",
        refusalCode(error),
      );
    }
  }

  /**
   * A write to an MCP tool, through the ledger. The ledger row is the step's one
   * effect key; what an unproven send means depends on the Admin's class (see
   * `dispatchMcpEffect`). An unclassified tool is treated as opaque.
   */
  async function runMcpWrite(
    request: EngineStepRequest,
    connectionId: string,
    tool: string,
    write: Readonly<{
      arguments: Record<string, unknown>;
      pinnedDigest: string;
      effectClass: string | null;
      keyArgument: string | null;
      pairedRead: string | null;
      allowed: readonly unknown[];
      runStepId: string | null;
      asyncForm: McpAsyncForm | null;
    }>,
  ): Promise<EngineStepResult> {
    if (mcpExecutor === undefined) {
      return toolCallFailed(
        "TOOL_CALL_MCP_UNAVAILABLE",
        "This server has no MCP tool broker configured.",
      );
    }
    if (write.runStepId === null) {
      return toolCallFailed(
        "TOOL_CALL_MCP_STEP_UNKNOWN",
        "The run has no step row for this call, so its write cannot be recorded.",
      );
    }
    // A write that could not be confirmed later is not sent: the binding must
    // admit the read the Admin paired with it.
    if (
      write.effectClass === "write_reconcilable" &&
      (write.pairedRead === null || !write.allowed.includes(write.pairedRead))
    ) {
      return toolCallFailed(
        "TOOL_CALL_MCP_RECONCILE_UNPINNED",
        "The read paired with this write is not pinned to the step, so an unproven write could not be confirmed.",
      );
    }
    if (
      write.effectClass === "write_async" &&
      (write.asyncForm === null ||
        !write.allowed.includes(write.asyncForm.pollTool))
    ) {
      return toolCallFailed(
        "TOOL_CALL_MCP_ASYNC_UNPINNED",
        "This step was published before its tool was an asynchronous write, so its poll is not pinned.",
      );
    }
    const key = toolCallEffectKey(request);
    const args = write.asyncForm !== null
      ? { ...write.arguments, [write.asyncForm.effectKeyArgument]: key }
      : write.effectClass === "write_idempotent" &&
          write.keyArgument !== null &&
          write.arguments[write.keyArgument] === undefined
      ? { ...write.arguments, [write.keyArgument]: key }
      : write.arguments;
    try {
      const prepared = await mcpExecutor.prepareMcpEffect({
        organizationId: request.organizationId,
        actorRef: request.requestedBy,
        requestingPrincipalId: request.requestedBy,
        connectionId,
        tool,
        snapshotDigest: write.pinnedDigest,
        arguments: args,
        idempotencyKey: key,
        runStepId: write.runStepId,
      });
      const ran = await mcpExecutor.runEffect({
        organizationId: request.organizationId,
        effectId: prepared.effectId,
        requestId: request.traceId,
        traceId: request.traceId,
      });
      switch (ran.outcome) {
        case "confirmed":
          return {
            kind: "completed",
            output: actionResultSchema().parse({
              accepted: true,
              operation: tool,
              externalEffectId: ran.effect.id,
              result: ran.effect.safeResult ?? null,
            }),
          };
        case "failed":
          if (ran.effect.failureCode === "handshake_failed") {
            return toolCallFailed(
              "TOOL_CALL_MCP_HANDSHAKE_FAILED",
              "The MCP server did not answer the opening handshake, so the call was never sent.",
            );
          }
          return effectFailed(
            ran.effect,
            providerMessageOf(ran.effect.safeResult) ??
              "The service did not finish the request.",
          );
        default:
          // In flight, uncertain or scheduled for another try: the engine looks
          // again and the same key reconciles it. An opaque write whose outcome
          // is unknown stays here until a person settles it.
          return { kind: "pending" };
      }
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      if (await sends.wasSent(request)) return providerFailed(error);
      return toolCallFailed(
        "TOOL_CALL_MCP_REFUSED",
        "The write was refused before anything was sent.",
        refusalCode(error),
      );
    }
  }

  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.ToolCallInput.safeParse(request.input);
    if (!parsed.success) {
      return toolCallFailed(
        "TOOL_CALL_INPUT_INVALID",
        "The step input does not match the tool call contract.",
      );
    }
    const input = parsed.data;
    const kind = await kindOf(request.organizationId, input.connectionId);
    if (kind === null) {
      return toolCallFailed(
        "TOOL_CALL_CONNECTION_NOT_FOUND",
        "The organization has no connection with that id.",
      );
    }
    if (kind === "mcp") return await runMcp(request, input);
    if (input.toolVersion === undefined || input.resourceId === undefined) {
      return toolCallFailed(
        "TOOL_CALL_INPUT_INVALID",
        "An integration tool call names the pinned tool version and the resource.",
      );
    }
    const snapshots = deps.snapshots ?? {
      load: (snapshotKey) =>
        withPgTransaction(
          deps.database,
          (transaction) =>
            connection.snapshotsFor(transaction).load(snapshotKey),
        ),
    };
    const snapshotsFor = deps.snapshots === undefined
      ? connection.snapshotsFor
      : () => deps.snapshots!;
    const providerRequests: ProviderRequestPort = {
      request: (bound, ref, input, allowed, signal) =>
        deps.providerRequests.request(
          bound,
          ref,
          input,
          allowed,
          signal,
          () => sends.markStep(request),
        ),
    };
    try {
      const result = await invokeIntegration({
        database: deps.database,
        registry: deps.registry,
        snapshotsFor,
        providerRequests,
        snapshots,
        ...deps.effects,
      }, {
        organizationId: request.organizationId,
        actorRef: request.requestedBy,
        connectionId: input.connectionId,
        input: {
          actionId: input.tool,
          actionVersion: input.toolVersion,
          resourceId: input.resourceId,
          arguments: input.arguments,
        },
        idempotencyKey: toolCallEffectKey(request),
        traceId: request.traceId,
      });
      if (result.route === "ledger") {
        switch (result.run.outcome) {
          case "confirmed":
            break;
          case "failed":
            return effectFailed(
              result.run.effect,
              "The provider did not accept the write.",
            );
          default:
            // In flight, uncertain or scheduled for another try: the engine
            // looks again and the same key reconciles it.
            return { kind: "pending" };
        }
      }
      const response = toConnectionInvokeResponse(result);
      return {
        kind: "completed",
        output: actionResultSchema().parse({
          ...response,
          result: withoutServerFileMarker(response.result),
        }),
      };
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      if (await sends.wasSent(request)) return providerFailed(error);
      if (error.code === "UNPROCESSABLE") {
        return toolCallFailed(
          "TOOL_CALL_ARGUMENTS_REFUSED",
          "The call was refused before anything was sent: the tool or its arguments are not valid.",
        );
      }
      return toolCallFailed(
        "TOOL_CALL_REFUSED",
        "The connection refused the call.",
        refusalCode(error),
      );
    }
  }

  async function probeVerdictOf(
    organizationId: string,
    versionId: string,
  ): Promise<{ status: string } & FileRefusal> {
    return await withPgTransaction(deps.database, async (tx) => {
      const found = await tx.query<{ status: string } & FileRefusal>(
        `select publication_status as status, refused_reason as reason,
                refused_rule_type as rule
           from bakery.artifact_versions
          where organization_id = $1 and id = $2`,
        [organizationId, versionId],
      );
      return found.rows[0] ?? { status: "refused", reason: null, rule: null };
    });
  }

  async function keepReturnedFile(
    request: EngineStepRequest,
    result: EngineStepResult,
  ): Promise<EngineStepResult> {
    const declared = request.declaredOutput;
    if (declared === undefined || result.kind !== "completed") return result;
    const output = result.output as Record<string, unknown>;
    const afterPaidSend = (failed: EngineStepResult) =>
      fileFailureAfterSend(failed, output.result);
    const split = splitReturnedFile(output.result);
    if (split === "missing") {
      return afterPaidSend(toolCallFailed(
        "TOOL_CALL_FILE_MISSING",
        "The step saves the tool's file, and the tool returned none.",
      ));
    }
    if (split === "refused") {
      return afterPaidSend(toolCallFailed(
        "TOOL_CALL_FILE_REFUSED_SHAPE",
        "The tool's file must be one base64 file or one https link, with a media type.",
      ));
    }
    const releaseHeld = () => {
      if ("heldId" in split.file) fileHold.release(split.file.heldId);
    };
    try {
      const bytes = await readReturnedFile(split.file, {
        organizationId: request.organizationId,
        limits: fileLimits,
        hold: fileHold,
        ...(deps.fileFetch === undefined ? {} : { fileFetch: deps.fileFetch }),
      });
      const saved = await saveReturnedFile(
        {
          database: deps.database,
          ...(deps.blobStore === undefined
            ? {}
            : { blobStore: deps.blobStore }),
        },
        request,
        declared,
        bytes,
      );
      releaseHeld();
      const verdict = await probeVerdictOf(
        request.organizationId,
        saved.ref.versionId,
      );
      if (verdict.status === "staged") return { kind: "pending" };
      if (verdict.status === "refused") {
        return afterPaidSend({
          kind: "failed",
          code: "TOOL_CALL_FILE_PROBE_REFUSED",
          ...refusedFile(verdict),
        });
      }
      return {
        kind: "completed",
        output: actionResultSchema().parse({
          ...output,
          result: { ...split.rest, file: saved.summary },
          artifacts: [saved.ref],
        }),
      };
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      releaseHeld();
      return afterPaidSend(toolCallFailed(
        "TOOL_CALL_FILE_REFUSED",
        "The file the tool returned could not be saved.",
        refusalCode(error),
      ));
    }
  }

  return {
    handles: (action) => action === TOOL_CALL_ACTION,
    async run(request) {
      const result = request.action === TOOL_CALL_ACTION
        ? await keepReturnedFile(request, await run(request))
        : toolCallFailed(
          "TOOL_CALL_ACTION_UNKNOWN",
          "This runner does not own that action.",
        );
      return result.kind === "failed"
        ? settleToolCallFailure(result, await sends.wasSent(request))
        : result;
    },
  };
}
