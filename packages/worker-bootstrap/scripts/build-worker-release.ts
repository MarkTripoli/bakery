import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { build } from "esbuild";
import { argument } from "./release-signing.ts";
import { launcherFor } from "./worker-launcher.ts";

const run = promisify(execFile);
const REPOSITORY_ROOT = new URL("../../..", import.meta.url).pathname;

export const WORKER_LAUNCH_ENTRY = "apps/worker/scripts/run-worker.sh";
export const WORKER_SELF_CHECK_MODULE = "apps/worker/src/main.ts";

export const WORKER_BUNDLES: readonly string[] = [
  "apps/worker/src/main.ts",
  "apps/worker/src/net-guard-bootstrap.ts",
  "apps/worker/src/renew-claude-login.ts",
  "apps/worker/scripts/worker-permissions.ts",
  "apps/worker/scripts/install-stdio-programs.ts",
  "apps/worker/scripts/probe-native.ts",
  "apps/worker/scripts/egress-relay.ts",
];

export const WORKER_FILES: readonly string[] = [
  WORKER_LAUNCH_ENTRY,
  "apps/worker/scripts/worker-sandbox.sh",
  "infra/exec-boundary/launch.sh",
  "infra/exec-boundary/egress.sh",
  "infra/exec-boundary/egress-inner.sh",
];

const MODULE_PACKAGE = `${JSON.stringify({ type: "module", private: true })}\n`;
const REQUIRE_SHIM =
  'import { createRequire as __bakeryCreateRequire } from "node:module"; const require = __bakeryCreateRequire(import.meta.url);';

async function stagePayload(stage: string, root: string): Promise<void> {
  await build({
    absWorkingDir: root,
    entryPoints: WORKER_BUNDLES.map((entry) => join(root, entry)),
    outbase: root,
    outdir: stage,
    outExtension: { ".js": ".ts" },
    chunkNames: "apps/worker/src/[name]-[hash]",
    bundle: true,
    splitting: true,
    platform: "node",
    format: "esm",
    target: "node24",
    legalComments: "none",
    banner: { js: REQUIRE_SHIM },
    logLevel: "warning",
  });
  for (const entry of WORKER_FILES) {
    const out = join(stage, entry);
    await mkdir(dirname(out), { recursive: true });
    await copyFile(join(root, entry), out);
    await chmod(out, 0o755);
  }
  await writeFile(join(stage, "package.json"), MODULE_PACKAGE);
  await writeFile(join(stage, "apps/worker/package.json"), MODULE_PACKAGE);
}

export async function buildWorkerPayload(
  root = REPOSITORY_ROOT,
): Promise<Uint8Array> {
  const work = await mkdtemp(join(tmpdir(), "bakery-worker-build-"));
  try {
    const stage = join(work, "stage");
    await mkdir(stage);
    await stagePayload(stage, root);
    const archive = join(work, "payload.tar");
    await run("tar", [
      "--sort=name",
      "--mtime=@0",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "-cf",
      archive,
      "-C",
      stage,
      ".",
    ]);
    await run("gzip", ["-n", "-9", archive]);
    return new Uint8Array(await readFile(`${archive}.gz`));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function buildWorkerRelease(
  out: string,
  release?: string,
  root = REPOSITORY_ROOT,
): Promise<void> {
  const launcher = launcherFor(
    await buildWorkerPayload(root),
    WORKER_LAUNCH_ENTRY,
    { release, selfCheckModule: WORKER_SELF_CHECK_MODULE },
  );
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, launcher, { mode: 0o755 });
  await chmod(out, 0o755);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  await buildWorkerRelease(
    argument(args, "out"),
    args.includes("--release") ? argument(args, "release") : undefined,
  );
}
