import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  harnessCredentialSecrets,
  readHarnessCredentialFile,
} from "./harness-common.ts";

export const CLAUDE_CREDENTIALS_FILE = ".credentials.json";
export const CLAUDE_SIGN_IN_KEY = "claudeAiOauth";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function claudeSignInPart(parsed: unknown): JsonRecord | undefined {
  if (!isRecord(parsed)) return undefined;
  const signIn = parsed[CLAUDE_SIGN_IN_KEY];
  return isRecord(signIn) ? signIn : undefined;
}

const CLAUDE_SECRET_FIELDS = ["accessToken", "refreshToken"] as const;

function claudeSecretFields(parsed: unknown): JsonRecord | undefined {
  const signIn = claudeSignInPart(parsed);
  if (signIn === undefined) return undefined;
  return Object.fromEntries(
    CLAUDE_SECRET_FIELDS.map((field) => [field, signIn[field]]),
  );
}

export function claudeCredentialSecrets(
  file: string,
): Promise<readonly string[]> {
  return harnessCredentialSecrets(file, claudeSecretFields);
}

function withoutRenewalToken(signIn: JsonRecord): JsonRecord {
  return Object.fromEntries(
    Object.entries(signIn).filter(([field]) => field !== "refreshToken"),
  );
}

export async function writeClaudeSignInCopy(
  sourceFile: string,
  destinationFile: string,
): Promise<boolean> {
  let signIn: JsonRecord | undefined;
  try {
    signIn = claudeSignInPart(await readHarnessCredentialFile(sourceFile));
  } catch {
    return false;
  }
  if (signIn === undefined) return false;
  const destinationRoot = dirname(destinationFile);
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
  await chmod(destinationRoot, 0o700);
  const staged = join(destinationRoot, `.sign-in-${randomUUID()}.tmp`);
  try {
    await writeFile(
      staged,
      JSON.stringify({ [CLAUDE_SIGN_IN_KEY]: withoutRenewalToken(signIn) }),
      { mode: 0o600, flag: "wx" },
    );
    await chmod(staged, 0o600);
    await rename(staged, destinationFile);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
  return true;
}
