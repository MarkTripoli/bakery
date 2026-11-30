import type { z } from "zod";
import { contractSchemas } from "../../../packages/contracts/src/contracts.ts";
import { type AttemptProof, attemptProofOf } from "./client.ts";
import type { ExecutionOutcome, WorkerExecutor } from "./executor.ts";
import type { JobAssignment } from "./types.ts";
import { NATIVE_OUTPUT_LIMITS } from "./native-output.ts";

export const ModelKeySchema = contractSchemas.WorkerModelKey;
export type ModelKey = z.infer<typeof ModelKeySchema>;

export type ReadModelKey = (
  attemptId: string,
  proof: AttemptProof,
) => Promise<ModelKey>;

export type AttemptReads<T> = Readonly<{
  read: (attemptId: string, proof: AttemptProof) => Promise<T>;
  forget: (attemptId: string) => void;
}>;

export type AttemptModelKeys = AttemptReads<ModelKey>;

export function readOncePerAttempt(read: ReadModelKey): AttemptModelKeys {
  return rememberPerAttempt(read);
}

export function rememberPerAttempt<T>(
  read: (attemptId: string, proof: AttemptProof) => Promise<T>,
): AttemptReads<T> {
  const remembered = new Map<string, Promise<T>>();
  return {
    read: (attemptId, proof) => {
      const key = `${attemptId}:${proof.fence}`;
      const known = remembered.get(key);
      if (known !== undefined) return known;
      const pending = read(attemptId, proof);
      remembered.set(key, pending);
      pending.catch(() => remembered.delete(key));
      return pending;
    },
    forget: (attemptId) => {
      for (const key of [...remembered.keys()]) {
        if (key.startsWith(`${attemptId}:`)) remembered.delete(key);
      }
    },
  };
}

export function forgetModelKeyWhenAttemptEnds(
  executor: WorkerExecutor,
  ...reads: readonly Pick<AttemptReads<unknown>, "forget">[]
): WorkerExecutor {
  return {
    ...executor,
    attemptEnded(attemptId) {
      executor.attemptEnded?.(attemptId);
      for (const remembered of reads) remembered.forget(attemptId);
    },
  };
}

export type MeteredModelKey = Readonly<{
  environment: Readonly<Record<string, string>>;
  secrets: readonly string[];
}>;

export type ModelKeyVariables = Readonly<
  Partial<Record<ModelKey["provider"], string>>
>;

export class ModelKeyUnavailable extends Error {
  override readonly name = "ModelKeyUnavailable";
}

export function paysWithApiKey(assignment: JobAssignment): boolean {
  return assignment.billing?.billingRoute === "api";
}

export async function meteredModelKey(
  assignment: JobAssignment,
  read: ReadModelKey | undefined,
  variables: ModelKeyVariables,
): Promise<MeteredModelKey | null> {
  if (!paysWithApiKey(assignment)) return null;
  const proof = attemptProofOf(assignment);
  if (read === undefined || proof === null) throw new ModelKeyUnavailable();
  let key: ModelKey;
  try {
    key = await read(assignment.attemptId, proof);
  } catch (error) {
    throw new ModelKeyUnavailable(undefined, { cause: error });
  }
  const variable = variables[key.provider];
  if (variable === undefined) throw new ModelKeyUnavailable();
  if (
    new TextEncoder().encode(key.apiKey).byteLength >
      NATIVE_OUTPUT_LIMITS.credentialSecretBytes
  ) throw new ModelKeyUnavailable("MODEL_KEY_TOO_LONG_TO_REDACT");
  return { environment: { [variable]: key.apiKey }, secrets: [key.apiKey] };
}

export type AccountHomeFor = (
  assignment: JobAssignment,
) => Promise<string | null>;

export type AccountHomes = () => readonly string[] | null;

export async function anyAccountHomeReady(
  accountHomes: AccountHomes | undefined,
  defaultHome: string,
  ready: (home: string) => Promise<boolean>,
): Promise<boolean> {
  for (const home of accountHomes?.() ?? [defaultHome]) {
    if (await ready(home)) return true;
  }
  return false;
}

export function accountSourceDir(
  accountHomeFor: AccountHomeFor | undefined,
  assignment: JobAssignment,
  defaultHome: string,
  unavailableMessage: string,
): () => Promise<string> {
  let pending: Promise<string> | undefined;
  return () =>
    pending ??= (async () => {
      try {
        return (await accountHomeFor?.(assignment)) ?? defaultHome;
      } catch {
        throw new Error(unavailableMessage);
      }
    })();
}

export async function redactionSourceDir(
  accountHomeFor: AccountHomeFor | undefined,
  assignment: JobAssignment,
  defaultHome: string,
): Promise<string> {
  return (await accountHomeFor?.(assignment)) ?? defaultHome;
}

export type HarnessCredentials =
  | Readonly<{
    ok: true;
    secrets: readonly string[];
    environment: Readonly<Record<string, string>>;
  }>
  | Readonly<{ ok: false; outcome: ExecutionOutcome }>;

export async function harnessCredentials(input: {
  assignment: JobAssignment;
  readModelKey: ReadModelKey | undefined;
  variables: ModelKeyVariables;
  prepareNative: () => Promise<void>;
  nativeSecrets: () => Promise<readonly string[]>;
  unavailable: () => ExecutionOutcome;
  nativeUnavailableMessage: string;
  nativeFailed: () => ExecutionOutcome;
}): Promise<HarnessCredentials> {
  const unavailable = (): HarnessCredentials => ({
    ok: false,
    outcome: input.unavailable(),
  });
  let metered: MeteredModelKey | null;
  try {
    metered = await meteredModelKey(
      input.assignment,
      input.readModelKey,
      input.variables,
    );
  } catch {
    return unavailable();
  }
  if (metered !== null) {
    return {
      ok: true,
      secrets: metered.secrets,
      environment: metered.environment,
    };
  }
  try {
    await input.prepareNative();
  } catch (error) {
    if (
      error instanceof Error && error.message === input.nativeUnavailableMessage
    ) return unavailable();
    return { ok: false, outcome: input.nativeFailed() };
  }
  try {
    return { ok: true, secrets: await input.nativeSecrets(), environment: {} };
  } catch {
    return unavailable();
  }
}
