import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { readRecord } from "./bounded-read.ts";

export const BUILD_TRUST_DIRECTORY = "trust";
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

export function buildTrustPath(installRoot: string): string {
  return join(installRoot, BUILD_TRUST_DIRECTORY, BUILD_TRUST_FILE);
}

export function readBuildTrust(
  installRoot: string,
): Promise<BuildTrust | null> {
  return readBuildTrustFile(buildTrustPath(installRoot));
}

export async function readBuildTrustFile(
  path: string,
): Promise<BuildTrust | null> {
  try {
    return parseBuildTrust(JSON.parse(await readRecord(path)));
  } catch {
    return null;
  }
}

export async function writeBuildTrust(
  installRoot: string,
  trust: BuildTrust,
): Promise<void> {
  await mkdir(join(installRoot, BUILD_TRUST_DIRECTORY), {
    recursive: true,
    mode: 0o755,
  });
  const path = buildTrustPath(installRoot);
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
