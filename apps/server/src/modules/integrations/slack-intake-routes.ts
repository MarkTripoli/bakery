import type { SecretsKeyConfig } from "@bakery/config";
import { StandardError } from "@bakery/contracts/http";
import type { Context, Hono } from "hono";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { AuthVariables } from "../auth/middleware.ts";
import { openInstallationSecret } from "../secrets/installation-secrets.ts";
import { INTAKE_MAX_BODY_BYTES, readBoundedBody } from "./intake-body.ts";
import { receiveSlackEvent, type SlackSigningSecret } from "./slack-intake.ts";
import {
  readSlackRequestHeaders,
  verifySlackRequestSignature,
} from "./slack-request.ts";
import { isSlackAppId } from "./slack-scope.ts";
import {
  readSlackInteractionPayload,
  readSlackPress,
} from "../work/request-slack-press.ts";
import { commitSlackInteractionReceipt } from "./slack-interactions.ts";
import { commitSlackReceipt, findSlackInstallation } from "./slack-receipts.ts";
import { sha256Hex } from "./intake-signature.ts";
import {
  decideSlackCommand,
  findSlackCommandInstallation,
  readSlackCommand,
  slackCommandAnswer,
} from "./slack-commands.ts";

export const SLACK_EVENTS_PATH = "/v1/webhooks/slack/events";
export const SLACK_INTERACTIONS_PATH = "/v1/webhooks/slack/interactions";
export const SLACK_COMMANDS_PATH = "/v1/webhooks/slack/commands";
const SLACK_INTAKE_DEADLINE_MS = 2_500;
const MAX_SLACK_SIGNING_SECRET_CANDIDATES = 4;
const MAX_SLACK_INTERACTION_SECRET_CANDIDATES = 16;

type SlackIntakeRouteOptions = {
  readonly database: PgDatabase;
  readonly secretsKey?: SecretsKeyConfig;
  readonly now?: () => number;
  readonly deadlineMs?: number;
};

type SlackSecretRow = {
  readonly appId: string;
  readonly signingSecretId: string;
};
async function readSlackSigningSecret(
  transaction: Parameters<typeof openInstallationSecret>[0],
  options: SlackIntakeRouteOptions,
  row: SlackSecretRow,
): Promise<SlackSigningSecret | null> {
  try {
    const plaintext = await openInstallationSecret(
      transaction,
      options.secretsKey,
      row.signingSecretId,
    );
    return {
      appId: row.appId,
      secret: new TextEncoder().encode(plaintext),
    };
  } catch {
    return null;
  }
}

async function readSlackSigningSecrets(
  options: SlackIntakeRouteOptions,
  appId: string,
  signal: AbortSignal,
  statuses: readonly string[] = ["active"],
): Promise<readonly SlackSigningSecret[]> {
  return await withPgTransaction(options.database, async (transaction) => {
    const result = await transaction.query<SlackSecretRow>(
      `select distinct app_id as "appId",
         signing_secret_id as "signingSecretId"
         from bakery.slack_installations
        where app_id = $1 and status = any($3::text[])
          and signing_secret_id is not null
        order by signing_secret_id
        limit $2`,
      [appId, MAX_SLACK_SIGNING_SECRET_CANDIDATES, statuses],
    );
    const candidates: SlackSigningSecret[] = [];
    for (const row of result.rows) {
      const candidate = await readSlackSigningSecret(
        transaction,
        options,
        row,
      );
      if (candidate !== null) candidates.push(candidate);
    }
    return candidates;
  }, signal);
}

async function handleSlackEvent(
  context: Context<{ Variables: AuthVariables }>,
  options: SlackIntakeRouteOptions,
): Promise<Response> {
  const request = context.req.raw;
  const controller = new AbortController();
  const abort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => controller.abort("deadline"),
    options.deadlineMs ?? SLACK_INTAKE_DEADLINE_MS,
  );
  try {
    const raw = await readBoundedBody(
      request,
      INTAKE_MAX_BODY_BYTES,
      controller.signal,
    );
    const now = options.now ?? Date.now;
    const result = await receiveSlackEvent({
      raw,
      signatureHeader: request.headers.get("x-slack-signature"),
      timestampHeader: request.headers.get("x-slack-request-timestamp"),
    }, {
      signingSecrets: (appId) =>
        readSlackSigningSecrets(options, appId, controller.signal),
      findInstallation: (appId, teamId) =>
        withPgTransaction(
          options.database,
          (transaction) =>
            findSlackInstallation(transaction, { appId, teamId }),
          controller.signal,
        ),
      commit: async ({ installation, eventId, payloadDigest, decision }) => {
        try {
          return await withPgTransaction(
            options.database,
            (transaction) =>
              commitSlackReceipt(transaction, {
                installationId: installation.installationId,
                appId: installation.appId,
                eventId,
                payloadDigest,
                decision,
                now: new Date(now()),
              }),
            controller.signal,
          );
        } catch (error) {
          if (decision.kind !== "ignore") {
            throw new StandardError({
              code: "DEPENDENCY_UNAVAILABLE",
              cause: error,
            });
          }
          throw error;
        }
      },
      sha256Hex,
      now,
    });
    if (result.kind === "refused") {
      throw new StandardError({ code: result.code });
    }
    if (result.kind === "challenge") {
      return context.json({ challenge: result.challenge }, 200, {
        "Cache-Control": "no-store",
      });
    }
    return context.json(
      {
        disposition: result.disposition,
        receiptId: result.receiptId,
      },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch (error) {
    if (controller.signal.aborted && !request.signal.aborted) {
      throw new StandardError({ code: "DEPENDENCY_TIMEOUT", cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

export type SlackInteractionRouteOptions = SlackIntakeRouteOptions;

async function readEverySlackSigningSecret(
  options: SlackIntakeRouteOptions,
  signal: AbortSignal,
): Promise<readonly SlackSigningSecret[]> {
  return await withPgTransaction(options.database, async (transaction) => {
    const result = await transaction.query<SlackSecretRow>(
      `select distinct app_id as "appId",
         signing_secret_id as "signingSecretId"
         from bakery.slack_installations
        where status = 'active' and signing_secret_id is not null
        order by app_id, signing_secret_id
        limit $1`,
      [MAX_SLACK_INTERACTION_SECRET_CANDIDATES],
    );
    const candidates: SlackSigningSecret[] = [];
    for (const row of result.rows) {
      const candidate = await readSlackSigningSecret(
        transaction,
        options,
        row,
      );
      if (candidate !== null) candidates.push(candidate);
    }
    return candidates;
  }, signal);
}

async function signingAppIds(
  request: Request,
  raw: Uint8Array<ArrayBuffer>,
  options: SlackIntakeRouteOptions,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const headers = readSlackRequestHeaders({
    signatureHeader: request.headers.get("x-slack-signature"),
    timestampHeader: request.headers.get("x-slack-request-timestamp"),
    nowMs: (options.now ?? Date.now)(),
  });
  if (!headers.ok) throw new StandardError({ code: "AUTH_INVALID" });
  const candidates = await readEverySlackSigningSecret(options, signal);
  const signers = new Set<string>();
  try {
    for (const candidate of candidates) {
      if (
        await verifySlackRequestSignature({
          secret: candidate.secret,
          headers,
          raw,
        })
      ) signers.add(candidate.appId);
    }
  } finally {
    for (const candidate of candidates) candidate.secret.fill(0);
  }
  if (signers.size === 0) throw new StandardError({ code: "AUTH_INVALID" });
  return signers;
}

async function verifySlackSignature(
  request: Request,
  raw: Uint8Array<ArrayBuffer>,
  options: SlackIntakeRouteOptions,
  signal: AbortSignal,
  appId: string,
  statuses: readonly string[],
): Promise<void> {
  const headers = readSlackRequestHeaders({
    signatureHeader: request.headers.get("x-slack-signature"),
    timestampHeader: request.headers.get("x-slack-request-timestamp"),
    nowMs: (options.now ?? Date.now)(),
  });
  if (!headers.ok) throw new StandardError({ code: "AUTH_INVALID" });
  const candidates = await readSlackSigningSecrets(
    options,
    appId,
    signal,
    statuses,
  );
  let verified = false;
  try {
    for (const candidate of candidates) {
      if (
        await verifySlackRequestSignature({
          secret: candidate.secret,
          headers,
          raw,
        })
      ) {
        verified = true;
        break;
      }
    }
  } finally {
    for (const candidate of candidates) candidate.secret.fill(0);
  }
  if (!verified) throw new StandardError({ code: "AUTH_INVALID" });
}

async function handleSlackInteraction(
  context: Context<{ Variables: AuthVariables }>,
  options: SlackInteractionRouteOptions,
): Promise<Response> {
  const request = context.req.raw;
  const controller = new AbortController();
  const abort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => controller.abort("deadline"),
    options.deadlineMs ?? SLACK_INTAKE_DEADLINE_MS,
  );
  try {
    const raw = await readBoundedBody(
      request,
      INTAKE_MAX_BODY_BYTES,
      controller.signal,
    );
    const signers = await signingAppIds(
      request,
      raw,
      options,
      controller.signal,
    );
    const payload = readSlackInteractionPayload(raw);
    if (payload === null) {
      throw new StandardError({ code: "MALFORMED_REQUEST" });
    }
    const appId = payload.api_app_id;
    if (!isSlackAppId(appId) || !signers.has(appId)) {
      throw new StandardError({ code: "AUTH_INVALID" });
    }
    const reading = readSlackPress(payload);
    if (reading.kind === "ignored") {
      return context.body(null, 200, { "Cache-Control": "no-store" });
    }
    const press = reading.press;
    const payloadDigest = await sha256Hex(raw);
    const now = options.now ?? Date.now;
    const committed = await withPgTransaction(
      options.database,
      async (transaction) => {
        const installation = await findSlackInstallation(transaction, {
          appId: press.appId,
          teamId: press.teamId,
        });
        if (installation === null) return null;
        return await commitSlackInteractionReceipt(transaction, {
          installation,
          press,
          payloadDigest,
          now: new Date(now()),
        });
      },
      controller.signal,
    ).catch((error: unknown) => {
      if (error instanceof StandardError) throw error;
      throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE", cause: error });
    });
    if (committed === null) throw new StandardError({ code: "AUTH_INVALID" });
    if (committed.kind === "conflict") {
      throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
    }
    return context.body(null, 200, { "Cache-Control": "no-store" });
  } catch (error) {
    if (controller.signal.aborted && !request.signal.aborted) {
      throw new StandardError({ code: "DEPENDENCY_TIMEOUT", cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

export type SlackCommandRouteOptions = SlackIntakeRouteOptions & {
  readonly publicBaseUrl: string;
};

async function handleSlackCommand(
  context: Context<{ Variables: AuthVariables }>,
  options: SlackCommandRouteOptions,
): Promise<Response> {
  const request = context.req.raw;
  const controller = new AbortController();
  const abort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => controller.abort("deadline"),
    options.deadlineMs ?? SLACK_INTAKE_DEADLINE_MS,
  );
  try {
    const raw = await readBoundedBody(
      request,
      INTAKE_MAX_BODY_BYTES,
      controller.signal,
    );
    const appId = new URLSearchParams(new TextDecoder().decode(raw)).get(
      "api_app_id",
    );
    if (!isSlackAppId(appId)) throw new StandardError({ code: "AUTH_INVALID" });
    await verifySlackSignature(
      request,
      raw,
      options,
      controller.signal,
      appId,
      [
        "active",
        "disabled",
      ],
    );
    const command = readSlackCommand(raw);
    if (command === null) {
      throw new StandardError({ code: "MALFORMED_REQUEST" });
    }
    const decided = await withPgTransaction(
      options.database,
      async (transaction) => {
        const installation = await findSlackCommandInstallation(
          transaction,
          command,
        );
        return installation === null ? null : {
          organizationId: installation.organizationId,
          outcome: await decideSlackCommand(transaction, installation, command),
        };
      },
      controller.signal,
    );
    if (decided === null) throw new StandardError({ code: "AUTH_INVALID" });
    const answer = slackCommandAnswer(
      options.publicBaseUrl,
      decided.organizationId,
      decided.outcome,
    );
    return answer === null
      ? context.body(null, 200, { "Cache-Control": "no-store" })
      : context.json(answer, 200, { "Cache-Control": "no-store" });
  } catch (error) {
    if (controller.signal.aborted && !request.signal.aborted) {
      throw new StandardError({ code: "DEPENDENCY_TIMEOUT", cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

export function mountSlackCommandRoute(
  app: Hono<{ Variables: AuthVariables }>,
  options: SlackCommandRouteOptions,
): void {
  app.post(
    SLACK_COMMANDS_PATH,
    (context) => handleSlackCommand(context, options),
  );
}

export function mountSlackIntakeRoute(
  app: Hono<{ Variables: AuthVariables }>,
  options: SlackIntakeRouteOptions,
): void {
  app.post(
    SLACK_EVENTS_PATH,
    (context) => handleSlackEvent(context, options),
  );
}

export function mountSlackInteractionRoute(
  app: Hono<{ Variables: AuthVariables }>,
  options: SlackInteractionRouteOptions,
): void {
  app.post(
    SLACK_INTERACTIONS_PATH,
    (context) => handleSlackInteraction(context, options),
  );
}
