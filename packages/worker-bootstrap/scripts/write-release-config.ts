import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { isRepository } from "../src/bootstrap.ts";
import { isExactRelease } from "../src/manifest.ts";
import {
  argument,
  integerArgument,
  parsePublicKeys,
  releaseConfigSource,
  ReleaseSigningError,
} from "./release-signing.ts";

const DEFAULT_OUTPUT = join(
  new URL("..", import.meta.url).pathname,
  "src/release-config.ts",
);

export async function writeReleaseConfig(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  output = DEFAULT_OUTPUT,
): Promise<string> {
  const repository = argument(args, "repository");
  if (!isRepository(repository)) {
    throw new ReleaseSigningError("--repository must be owner/name.");
  }
  const release = argument(args, "release");
  if (!isExactRelease(release)) {
    throw new ReleaseSigningError("--release must be an exact version.");
  }
  const source = releaseConfigSource({
    release,
    repository,
    publicKeys: parsePublicKeys(env.RELEASE_MANIFEST_PUBLIC_KEY ?? ""),
    protocol: integerArgument(args, "protocol"),
    stateFormat: integerArgument(args, "state-format"),
  });
  await writeFile(output, source);
  return source;
}

if (import.meta.main) {
  try {
    await writeReleaseConfig(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(
      error instanceof ReleaseSigningError
        ? error.message
        : "Writing the release config failed.",
    );
    process.exit(1);
  }
}
