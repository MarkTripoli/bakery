import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import process from "node:process";
import {
  argument,
  integerArgument,
  parsePublicKeys,
  publicKeyOf,
  readSigningKey,
  ReleaseSigningError,
  sha256Of,
  signManifest,
} from "./release-signing.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASE_TARGETS = [
  "linux-x64",
  "linux-arm64",
  "darwin-x64",
  "darwin-arm64",
];

export async function signReleaseManifest(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  now: Date,
): Promise<string> {
  const pem = env.RELEASE_MANIFEST_SIGNING_KEY ?? "";
  if (pem.trim() === "") {
    throw new ReleaseSigningError("RELEASE_MANIFEST_SIGNING_KEY is not set.");
  }
  const privateKey = readSigningKey(pem);
  const expected = parsePublicKeys(env.RELEASE_MANIFEST_PUBLIC_KEY ?? "");
  if (!expected.includes(publicKeyOf(privateKey))) {
    throw new ReleaseSigningError(
      "The signing key does not match any key in RELEASE_MANIFEST_PUBLIC_KEY.",
    );
  }
  const target = argument(args, "target");
  if (!RELEASE_TARGETS.includes(target)) {
    throw new ReleaseSigningError(`Unknown target ${target}.`);
  }
  const artifact = argument(args, "artifact");
  const bytes = await readFile(artifact);
  const validDays = integerArgument(args, "valid-days");
  if (validDays < 1) {
    throw new ReleaseSigningError("--valid-days must be at least 1.");
  }
  const envelope = signManifest(privateKey, {
    release: argument(args, "release"),
    issuedAt: now,
    expiresAt: new Date(now.getTime() + validDays * DAY_MS),
    protocol: {
      min: integerArgument(args, "protocol-min"),
      max: integerArgument(args, "protocol-max"),
    },
    stateFormat: integerArgument(args, "state-format"),
    targets: {
      [target]: {
        file: basename(artifact),
        size: bytes.byteLength,
        sha256: sha256Of(bytes),
      },
    },
  });
  await writeFile(argument(args, "out"), envelope, { mode: 0o644 });
  return envelope;
}

if (import.meta.main) {
  try {
    await signReleaseManifest(process.argv.slice(2), process.env, new Date());
  } catch (error) {
    console.error(
      error instanceof ReleaseSigningError
        ? error.message
        : "Signing the release manifest failed.",
    );
    process.exit(1);
  }
}
