import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { readRecord } from "./bounded-read.ts";

export const BUILD_TRUST_FILE = "build-trust.json";

export type BuildTrust = Readonly<{
  serverOrigin: string;
  keyId: string;
  publicKey: string;
}>;

export type ServerBuild = Readonly<{
  version: string;
  keyId: string;
  publicKey: string;
}>;

const KEY_ID = /^build-[0-9a-f]{16}$/;
const PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/;
const BUILD_VERSION = /^0\.0\.0-build\.[0-9a-f]{12}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseServerBuild(value: unknown): ServerBuild | null {
  const body = record(value);
  if (
    body === null || typeof body.version !== "string" ||
    !BUILD_VERSION.test(body.version) || typeof body.keyId !== "string" ||
    !KEY_ID.test(body.keyId) || typeof body.publicKey !== "string" ||
    !PUBLIC_KEY.test(body.publicKey)
  ) return null;
  return {
    version: body.version,
    keyId: body.keyId,
    publicKey: body.publicKey,
  };
}

export function parseBuildTrust(value: unknown): BuildTrust | null {
  const body = record(value);
  if (
    body === null || typeof body.serverOrigin !== "string" ||
    body.serverOrigin === "" || typeof body.keyId !== "string" ||
    !KEY_ID.test(body.keyId) || typeof body.publicKey !== "string" ||
    !PUBLIC_KEY.test(body.publicKey)
  ) return null;
  return {
    serverOrigin: body.serverOrigin,
    keyId: body.keyId,
    publicKey: body.publicKey,
  };
}

export function buildTrustPath(stateDirectory: string): string {
  return join(stateDirectory, BUILD_TRUST_FILE);
}

export async function readBuildTrust(
  stateDirectory: string,
): Promise<BuildTrust | null> {
  try {
    return parseBuildTrust(
      JSON.parse(await readRecord(buildTrustPath(stateDirectory))),
    );
  } catch {
    return null;
  }
}

export async function writeBuildTrust(
  stateDirectory: string,
  trust: BuildTrust,
): Promise<void> {
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const path = buildTrustPath(stateDirectory);
  const staged = `${path}.${process.pid}.tmp`;
  await writeFile(
    staged,
    `${
      JSON.stringify({
        serverOrigin: trust.serverOrigin,
        keyId: trust.keyId,
        publicKey: trust.publicKey,
      })
    }\n`,
    { mode: 0o600 },
  );
  await chmod(staged, 0o600);
  await rename(staged, path);
}
