import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  harnessCredentialSecrets,
  readHarnessCredentialFile,
} from "./harness-common.ts";

export const CLAUDE_CREDENTIALS_FILE = ".credentials.json";
const CLAUDE_SIGN_IN_KEY = "claudeAiOauth";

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
  await mkdir(dirname(destinationFile), { recursive: true, mode: 0o700 });
  await writeFile(
    destinationFile,
    JSON.stringify({ [CLAUDE_SIGN_IN_KEY]: signIn }),
    { mode: 0o600 },
  );
  await chmod(destinationFile, 0o600);
  return true;
}
