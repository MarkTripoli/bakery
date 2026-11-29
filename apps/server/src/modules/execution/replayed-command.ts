import type { Context } from "hono";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { runWithCommandReplay } from "../../platform/command-replay.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { jsonBodyResponse } from "./http.ts";

export type ReplayedCommand = {
  transaction: PgTransactionClient;
  organizationId: string;
  principalId: string;
  operation: string;
  target: string;
  idempotencyKey: string;
  expectedVersion?: number;
  input: unknown;
  requestId: string;
  traceId: string;
};

export async function replayedJsonCommand(
  context: Context,
  command: ReplayedCommand,
  run: () => Promise<unknown>,
): Promise<Response> {
  const replayScope = {
    request: context.req.raw,
    params: context.req.param(),
    requestId: command.requestId,
    traceId: command.traceId,
    signal: context.req.raw.signal,
    transaction: command.transaction,
    authority: {
      organizationId: command.organizationId,
      subject: { principalId: command.principalId },
    },
  };
  const actionContext: ActionContext = replayScope;
  const encoded = await runWithCommandReplay({
    context: actionContext,
    input: command.input,
    metadata: {
      operation: command.operation,
      target: command.target,
      idempotencyKey: command.idempotencyKey,
      ...(command.expectedVersion === undefined
        ? {}
        : { expectedVersion: command.expectedVersion }),
    },
    invokeAndEncode: async () => ({
      status: 200,
      body: new TextEncoder().encode(JSON.stringify(await run())),
      headers: { "content-type": "application/json" },
    }),
  });
  return jsonBodyResponse(
    new TextDecoder().decode(encoded.body),
    200,
    encoded.replayed === true,
  );
}
