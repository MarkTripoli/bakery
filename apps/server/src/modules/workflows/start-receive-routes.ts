import type { Context, Hono } from "hono";
import {
  getTraceId,
  problemResponse,
  StandardError,
} from "@bakery/contracts/http";
import {
  type WorkflowStartReceipt,
  WorkflowStartSubmissionSchema,
} from "@bakery/contracts/workflow-starts";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { AuthVariables } from "../auth/middleware.ts";
import {
  equalDigests,
  hmacSha256,
} from "../catalog/integration-providers/webhook-signature.ts";
import { readBoundedBody } from "../integrations/intake-body.ts";
import {
  parseSignatureHeader,
  sha256Hex,
} from "../integrations/intake-signature.ts";
import {
  START_DELIVERY_HEADER,
  START_SIGNATURE_HEADER,
} from "./start-address.ts";
import {
  type AddressKind,
  findAddressedStart,
  fireAddressedStart,
  readStartForm,
  type StartAddress,
} from "./start-receive.ts";

export const START_RECEIVE_MAX_BODY_BYTES = 65_536;
export const START_RECEIVE_DEADLINE_MS = 9_000;
const DELIVERY_KEY = /^[\x21-\x7e]{1,200}$/;

export type StartReceiveOptions = Readonly<{
  database: PgDatabase;
  secret: string;
  publicBaseUrl: string;
}>;

type AddressContext = Context<{ Variables: AuthVariables }>;

function addressOf(context: AddressContext): StartAddress {
  return {
    workflowId: context.req.param("workflowId") ?? "",
    startId: context.req.param("startId") ?? "",
    token: context.req.param("token") ?? "",
  };
}

function malformed(): StandardError {
  return new StandardError({ code: "MALFORMED_REQUEST" });
}

function parsedJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw malformed();
  }
}

async function deliveryKeyOf(
  context: AddressContext,
  body: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const supplied = context.req.header(START_DELIVERY_HEADER);
  if (supplied === undefined) return `body:${await sha256Hex(body)}`;
  if (!DELIVERY_KEY.test(supplied)) throw malformed();
  return `key:${supplied}`;
}

function signed(
  context: AddressContext,
  signingSecret: string,
  body: Uint8Array,
): boolean {
  const presented = parseSignatureHeader(
    context.req.header(START_SIGNATURE_HEADER) ?? null,
  );
  return presented !== null && equalDigests(
    presented,
    hmacSha256(new TextEncoder().encode(signingSecret), body),
  );
}

function answer(context: AddressContext, receipt: WorkflowStartReceipt) {
  return context.json(receipt, receipt.status === "started" ? 202 : 200);
}

async function guarded(
  context: AddressContext,
  options: StartReceiveOptions,
  work: (signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    START_RECEIVE_DEADLINE_MS,
  );
  try {
    return await work(controller.signal);
  } catch (error) {
    return problemResponse(context, error, {
      publicBaseUrl: options.publicBaseUrl,
      requestId: crypto.randomUUID(),
      traceId: getTraceId(context.req.raw),
    });
  } finally {
    clearTimeout(timer);
  }
}

async function receive(
  context: AddressContext,
  options: StartReceiveOptions,
  kind: AddressKind,
): Promise<Response> {
  return await guarded(context, options, async (signal) => {
    const body = await readBoundedBody(
      context.req.raw,
      START_RECEIVE_MAX_BODY_BYTES,
      signal,
    );
    const receipt = await withPgTransaction(
      options.database,
      async (transaction) => {
        const found = await findAddressedStart(
          transaction,
          options.secret,
          addressOf(context),
          kind,
        );
        if (kind === "form") {
          const submission = WorkflowStartSubmissionSchema.safeParse(
            parsedJson(body),
          );
          if (!submission.success) throw malformed();
          return await fireAddressedStart(
            transaction,
            found,
            `form:${submission.data.submissionId}`,
            submission.data.values,
          );
        }
        if (!signed(context, found.signingSecret, body)) {
          throw new StandardError({ code: "AUTH_INVALID" });
        }
        return await fireAddressedStart(
          transaction,
          found,
          await deliveryKeyOf(context, body),
          parsedJson(body),
        );
      },
    );
    return answer(context, receipt);
  });
}

export function mountStartReceivers(
  app: Hono<{ Variables: AuthVariables }>,
  options: StartReceiveOptions,
): void {
  app.post(
    "/v1/workflow-hooks/:workflowId/:startId/:token",
    (context) => receive(context, options, "webhook"),
  );
  app.post(
    "/v1/workflow-forms/:workflowId/:startId/:token",
    (context) => receive(context, options, "form"),
  );
  app.get(
    "/v1/workflow-forms/:workflowId/:startId/:token",
    (context) =>
      guarded(context, options, async () =>
        context.json(
          await readStartForm(
            options.database,
            options.secret,
            addressOf(context),
          ),
        )),
  );
}
