import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import process from "node:process";
import { KNOWN_TARGETS } from "../src/manifest.ts";
import { RELEASE_CONFIG } from "../src/release-config.ts";
import {
  argument,
  argumentList,
  integerArgument,
  parsePublicKeys,
  publicKeyOf,
  readSigningKey,
  ReleaseSigningError,
  sha256Of,
  signManifest,
} from "./release-signing.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

async function signedTargets(
  targets: readonly string[],
  artifacts: readonly string[],
) {
  if (targets.length !== artifacts.length) {
    throw new ReleaseSigningError("Give one --artifact for each --target.");
  }
  if (new Set(targets).size !== targets.length) {
    throw new ReleaseSigningError("Give each --target once.");
  }
  const unknown = targets.find((target) =>
    !(KNOWN_TARGETS as readonly string[]).includes(target)
  );
  if (unknown !== undefined) {
    throw new ReleaseSigningError(`Unknown target ${unknown}.`);
  }
  return Object.fromEntries(
    await Promise.all(targets.map(async (target, at) => {
      const artifact = artifacts[at]!;
      const bytes = await readFile(artifact);
      return [target, {
        file: basename(artifact),
        size: bytes.byteLength,
        sha256: sha256Of(bytes),
      }] as const;
    })),
  );
}

export async function signReleaseManifest(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  now: Date,
  shipped: readonly string[] =
    RELEASE_CONFIG?.trustRoot.map((key) => key.publicKey) ?? [],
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
  if (!shipped.includes(publicKeyOf(privateKey))) {
    throw new ReleaseSigningError(
      "The signing key is not in the committed release-config.ts, so Bakery's Add machine command could not install this release.",
    );
  }
  const targets = await signedTargets(
    argumentList(args, "target"),
    argumentList(args, "artifact"),
  );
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
    targets,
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
