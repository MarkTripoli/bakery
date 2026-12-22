import { contractSchemas } from "@bakery/contracts/contracts";
import {
  MESSAGE_DEFAULT_TOOL,
  MESSAGE_SEND_ACTION,
} from "@bakery/contracts/workflow-steps";
import type { PgDatabase } from "../../platform/database.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import {
  offlineRefusal,
  postgresRunEnvironment,
  type RunEnvironmentOf,
} from "./step-run-environment.ts";

export const TOOL_CALL_ACTION = "tool.call";

export type MessageSendStepDeps = Readonly<{
  database: PgDatabase;
  toolCall: EngineStepRunner;
  environmentOf?: RunEnvironmentOf;
}>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function effectIdOf(output: unknown): string | undefined {
  if (typeof output !== "object" || output === null) return undefined;
  const id = (output as Record<string, unknown>)["externalEffectId"];
  return typeof id === "string" ? id : undefined;
}

export function createMessageSendStepRunner(
  deps: MessageSendStepDeps,
): EngineStepRunner {
  const environmentOf = deps.environmentOf ??
    postgresRunEnvironment(deps.database);

  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.MessageSendInput.safeParse(request.input);
    if (!parsed.success) {
      return failed(
        "MESSAGE_SEND_INPUT_INVALID",
        "The send message step settings do not match what the step needs.",
      );
    }
    if (await environmentOf(request.organizationId, request.runId) !== "live") {
      return offlineRefusal("send a message");
    }
    const input = parsed.data;
    const sent = await deps.toolCall.run({
      ...request,
      action: TOOL_CALL_ACTION,
      input: {
        connectionId: input.connectionId,
        tool: MESSAGE_DEFAULT_TOOL.id,
        toolVersion: MESSAGE_DEFAULT_TOOL.version,
        resourceId: input.resourceId,
        arguments: { channel: input.channel, text: input.text },
      },
    });
    if (sent.kind !== "completed") return sent;
    const externalEffectId = effectIdOf(sent.output);
    return {
      kind: "completed",
      output: {
        channel: input.channel,
        operation: MESSAGE_DEFAULT_TOOL.id,
        ...(externalEffectId === undefined ? {} : { externalEffectId }),
      },
    };
  }

  return {
    handles: (action) => action === MESSAGE_SEND_ACTION,
    pacing: () => deps.toolCall.pacing?.(TOOL_CALL_ACTION),
    run: (request) =>
      request.action === MESSAGE_SEND_ACTION ? run(request) : Promise.resolve(
        failed(
          "MESSAGE_SEND_ACTION_UNKNOWN",
          "This runner does not own that action.",
        ),
      ),
  };
}
