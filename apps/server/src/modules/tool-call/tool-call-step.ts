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
import { createMcpEffectPort } from "../mcp/effect-port.ts";
import { invokeMcpTool, type McpInvokeDeps } from "../mcp/invoke.ts";
import {
  McpToolCallError,
  type McpToolCallFailure,
} from "../mcp/tool-transport.ts";
import { effectFailureFreesHold } from "../work/budget.ts";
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
} from "./returned-file.ts";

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
}>;

export const TOOL_CALL_ACTION = "tool.call";

/** The idempotency key of one step: the step's own identity, stricter than any author-supplied key. */
export function toolCallEffectKey(
  request: Readonly<{ runId: string; stepKey: string; iteration: number }>,
): string {
  return `${request.runId}:${request.stepKey}:${request.iteration}`;
}

export const TOOL_CALL_FAILURE_PHASES = {
  TOOL_CALL_ACTION_UNKNOWN: "before_send",
  TOOL_CALL_INPUT_INVALID: "before_send",
  TOOL_CALL_CONNECTION_NOT_FOUND: "before_send",
  TOOL_CALL_MCP_UNAVAILABLE: "before_send",
  TOOL_CALL_MCP_NOT_PINNED: "before_send",
  TOOL_CALL_MCP_CLASSIFICATION_STALE: "before_send",
  TOOL_CALL_MCP_OFFLINE: "before_send",
  TOOL_CALL_MCP_STEP_UNKNOWN: "before_send",
  TOOL_CALL_MCP_RECONCILE_UNPINNED: "before_send",
  TOOL_CALL_MCP_ASYNC_UNPINNED: "before_send",
  TOOL_CALL_MCP_REFUSED: "before_send",
  TOOL_CALL_ARGUMENTS_REFUSED: "before_send",
  TOOL_CALL_REFUSED: "before_send",
  TOOL_CALL_PROVIDER_FAILED: "after_send",
  TOOL_CALL_FILE_MISSING: "after_send",
  TOOL_CALL_FILE_REFUSED_SHAPE: "after_send",
  TOOL_CALL_FILE_PROBE_REFUSED: "after_send",
  TOOL_CALL_FILE_REFUSED: "after_send",
} as const satisfies Record<string, "before_send" | "after_send">;

export type ToolCallFailure = keyof typeof TOOL_CALL_FAILURE_PHASES;

export function toolCallFailed(
  failure: ToolCallFailure,
  message: string,
  detail?: string,
): EngineStepResult {
  const code = detail === undefined
    ? failure
    : `${failure}_${detail.toUpperCase()}`;
  return TOOL_CALL_FAILURE_PHASES[failure] === "before_send"
    ? { kind: "failed", code, message, freesHold: true }
    : { kind: "failed", code, message };
}

export const MCP_CALL_FAILURE_PHASES: Readonly<
  Record<McpToolCallFailure, "before_send" | "after_send">
> = {
  connection_unavailable: "before_send",
  transport_unsupported: "before_send",
  config_missing_placeholder: "before_send",
  endpoint_invalid: "before_send",
  refused_address: "before_send",
  timeout: "after_send",
  network_error: "after_send",
  response_too_large: "after_send",
  auth_rejected: "after_send",
  endpoint_not_found: "after_send",
  redirect_refused: "after_send",
  http_status: "after_send",
  invalid_response: "after_send",
  server_error: "after_send",
  tool_failed: "after_send",
  result_too_large: "after_send",
};

export function mcpCallFailed(reason: McpToolCallFailure): EngineStepResult {
  const code = `TOOL_CALL_MCP_${reason.toUpperCase()}`;
  const message = "The MCP server did not give a usable answer.";
  return MCP_CALL_FAILURE_PHASES[reason] === "before_send"
    ? { kind: "failed", code, message, freesHold: true }
    : { kind: "failed", code, message };
}

function providerFailed(error: StandardError): EngineStepResult {
  return toolCallFailed(
    "TOOL_CALL_PROVIDER_FAILED",
    "The service did not finish the request.",
    refusalCode(error),
  );
}

export function toolCallEffectFailed(
  message: string,
  effectFailureCode: string | null,
): EngineStepResult {
  return effectFailureFreesHold(effectFailureCode)
    ? {
      kind: "failed",
      code: "TOOL_CALL_EFFECT_FAILED",
      message,
      freesHold: true,
    }
    : { kind: "failed", code: "TOOL_CALL_EFFECT_FAILED", message };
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

export function createToolCallStepRunner(
  deps: ToolCallStepDeps,
): EngineStepRunner {
  const connection = connectionInvokeDeps(deps.registry, deps.providerRequests);
  const kindOf = deps.connectionKind ?? postgresConnectionKind(deps.database);
  const fileLimits = deps.returnedFile ?? DEFAULT_RETURNED_FILE_LIMITS;
  const fileHold = createFileHold();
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
    mcp: createMcpEffectPort({ database: deps.database, mcp: mcpDeps }),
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
    let sent = false;
    const sending: McpInvokeDeps = {
      ...mcpDeps,
      transport: {
        ...mcpDeps.transport,
        invoke: (call) => {
          sent = true;
          return mcpDeps.transport.invoke(call);
        },
      },
    };
    try {
      const result = await invokeMcpTool(sending, {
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
        return mcpCallFailed(error.reason);
      }
      if (!(error instanceof StandardError)) throw error;
      if (sent) return providerFailed(error);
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
    let sent = false;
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
      sent = true;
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
          return toolCallEffectFailed(
            providerMessageOf(ran.effect.safeResult) ??
              "The service did not finish the request.",
            ran.effect.failureCode,
          );
        default:
          // In flight, uncertain or scheduled for another try: the engine looks
          // again and the same key reconciles it. An opaque write whose outcome
          // is unknown stays here until a person settles it.
          return { kind: "pending" };
      }
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      if (sent) return providerFailed(error);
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
    let sent = false;
    try {
      const result = await invokeIntegration({
        onSend: () => {
          sent = true;
        },
        database: deps.database,
        registry: deps.registry,
        snapshotsFor,
        providerRequests: deps.providerRequests,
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
            return toolCallEffectFailed(
              "The provider did not accept the write.",
              result.run.effect.failureCode,
            );
          default:
            // In flight, uncertain or scheduled for another try: the engine
            // looks again and the same key reconciles it.
            return { kind: "pending" };
        }
      }
      return {
        kind: "completed",
        output: actionResultSchema().parse(toConnectionInvokeResponse(result)),
      };
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      if (sent) return providerFailed(error);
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
  ): Promise<{ status: string; reason: string | null }> {
    return await withPgTransaction(deps.database, async (tx) => {
      const found = await tx.query<
        { status: string; reason: string | null }
      >(
        `select publication_status as status, refused_reason as reason
           from bakery.artifact_versions
          where organization_id = $1 and id = $2`,
        [organizationId, versionId],
      );
      return found.rows[0] ?? { status: "refused", reason: null };
    });
  }

  async function keepReturnedFile(
    request: EngineStepRequest,
    result: EngineStepResult,
  ): Promise<EngineStepResult> {
    const declared = request.declaredOutput;
    if (declared === undefined || result.kind !== "completed") return result;
    const output = result.output as Record<string, unknown>;
    const split = splitReturnedFile(output.result);
    if (split === "missing") {
      return toolCallFailed(
        "TOOL_CALL_FILE_MISSING",
        "The step saves the tool's file, and the tool returned none.",
      );
    }
    if (split === "refused") {
      return toolCallFailed(
        "TOOL_CALL_FILE_REFUSED_SHAPE",
        "The tool's file must be one base64 file or one https link, with a media type.",
      );
    }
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
      const verdict = await probeVerdictOf(
        request.organizationId,
        saved.ref.versionId,
      );
      if (verdict.status === "staged") return { kind: "pending" };
      if (verdict.status === "refused") {
        return toolCallFailed(
          "TOOL_CALL_FILE_PROBE_REFUSED",
          verdict.reason ?? "The probe refused the file the tool returned.",
        );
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
      return toolCallFailed(
        "TOOL_CALL_FILE_REFUSED",
        "The file the tool returned could not be saved.",
        refusalCode(error),
      );
    }
  }

  return {
    handles: (action) => action === TOOL_CALL_ACTION,
    async run(request) {
      if (request.action !== TOOL_CALL_ACTION) {
        return toolCallFailed(
          "TOOL_CALL_ACTION_UNKNOWN",
          "This runner does not own that action.",
        );
      }
      return await keepReturnedFile(request, await run(request));
    },
  };
}
