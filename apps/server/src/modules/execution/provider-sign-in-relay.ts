import type { Context } from "hono";
import { z } from "zod";
import { CODING_AGENT_COMPONENT_KEYS } from "@bakery/contracts/coding-agents";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  importSignInPublicKey,
  isSignInCodeEnvelope,
  isSignInPublicKey,
} from "@bakery/contracts/sign-in-code";
import { parseContract, parseSecretContract } from "./http.ts";
import { noStoreJsonResponse, readinessWorkflows } from "./machines.ts";
import type { ExecutionRouteOptions } from "./shared.ts";
import { workerTransaction } from "./shared.ts";

const CODE_BODY_MAX_BYTES = 4_096;
const LINK_MAX_LENGTH = 2_048;
const READABLE_CODE_KEYS = new Set([
  "code",
  "devicecode",
  "usercode",
  "onetimecode",
  "logincode",
  "authcode",
  "authorizationcode",
  "verificationcode",
]);

const AttemptIdSchema = z.string().uuid().describe(
  "The sign-in attempt a worker route names.",
);

function unprocessable(): StandardError {
  return new StandardError({ code: "UNPROCESSABLE" });
}

export async function requireBrowserPublicKey(
  publicKey: string | undefined,
): Promise<string | null> {
  if (publicKey === undefined) return null;
  try {
    await importSignInPublicKey(publicKey);
  } catch {
    throw unprocessable();
  }
  return publicKey;
}

function carriesReadableCode(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) =>
    READABLE_CODE_KEYS.has(key.toLowerCase().replace(/[^a-z]/g, "")) ||
    carriesReadableCode(child)
  );
}

function isPlainHttpsLink(link: string): boolean {
  if (link.length > LINK_MAX_LENGTH || !URL.canParse(link)) return false;
  const url = new URL(link);
  return url.protocol === "https:" && url.username === "" &&
    url.password === "";
}

export async function parseProviderAuthReport(context: Context) {
  const input = await parseSecretContract(
    context,
    contractSchemas.WorkerProviderAuthAttemptReport,
  );
  const unsafe = carriesReadableCode(input.result) ||
    (input.link !== undefined && !isPlainHttpsLink(input.link)) ||
    (input.workerPublicKey !== undefined &&
      !isSignInPublicKey(input.workerPublicKey)) ||
    (input.deviceCodeEnvelope !== undefined &&
      !isSignInCodeEnvelope(input.deviceCodeEnvelope));
  if (unsafe) throw unprocessable();
  return input;
}

export async function parseSignInCodeSubmission(context: Context) {
  const input = await parseSecretContract(
    context,
    contractSchemas.WorkerProviderAuthCodeSubmit,
    CODE_BODY_MAX_BYTES,
  );
  if (!isSignInCodeEnvelope(input.codeEnvelope)) throw unprocessable();
  return input.codeEnvelope;
}

const AGENT_BY_COMPONENT: ReadonlyMap<string, string> = new Map(
  Object.entries(CODING_AGENT_COMPONENT_KEYS).map(([agentKey, component]) => [
    component,
    agentKey,
  ]),
);

export async function listWorkerProviderAuthAttempts(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const attempts = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) =>
      await readinessWorkflows(transaction, options).listOpenSignInAttempts({
        host: {
          id: identity.host.id,
          organizationId: identity.host.organization_id,
          credentialGeneration: identity.host.credential_generation,
        },
        now: new Date(),
      }),
  );
  const list = contractSchemas.WorkerProviderAuthAttemptList.parse({
    attempts: attempts.map(({ componentKey, ...attempt }) => ({
      ...attempt,
      agentKey: AGENT_BY_COMPONENT.get(componentKey),
    })),
  });
  return noStoreJsonResponse(list, 200);
}

export async function claimWorkerProviderAuthCode(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const authAttemptId = AttemptIdSchema.safeParse(context.req.param("id"));
  if (!authAttemptId.success) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  await parseContract(context, contractSchemas.Empty);
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) =>
      await readinessWorkflows(transaction, options).claimSignInCode({
        host: {
          id: identity.host.id,
          organizationId: identity.host.organization_id,
          credentialGeneration: identity.host.credential_generation,
        },
        authAttemptId: authAttemptId.data,
        now: new Date(),
      }),
  );
  return noStoreJsonResponse(
    contractSchemas.WorkerProviderAuthCodeClaim.parse(result.response),
    200,
  );
}
