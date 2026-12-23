import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  DurableCoreCommandResult,
  DurableCoreCommandRunner,
} from "../../../scripts/prove-durable-core.ts";

const REVISION = "a".repeat(40);
const PNPM_VERSION = "9.9.9";
const IMAGE_ID = `sha256:${"d".repeat(64)}`;
const PERMISSION_COMMANDS = ["stat", "getfacl", "chmod", "setfacl"];
const CHECKOUT_FILES = [
  "apps/server/main.ts",
  "packages/config/index.ts",
  "packages/contracts/index.ts",
  "packages/i18n/index.ts",
  "packages/persistence/index.ts",
  "docs/technical-design/api-catalog.json",
  "infra/postgres/init/001-roles.sh",
];

export async function createGrantCheckout(root: string): Promise<void> {
  await mkdir(join(root, ".git"), { recursive: true });
  for (const path of CHECKOUT_FILES) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "fixture\n");
  }
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ packageManager: `pnpm@${PNPM_VERSION}` }),
  );
}

function succeeded(stdout = ""): DurableCoreCommandResult {
  return { success: true, code: 0, stdout, stderr: "" };
}

function fakeDocker(
  args: readonly string[],
  devContainerUid: number,
): DurableCoreCommandResult {
  if (args[0] === "image" && args[1] === "inspect") {
    return succeeded(`${IMAGE_ID}\n`);
  }
  if (args[0] === "run") return succeeded(`${devContainerUid}\n`);
  if (args.includes("ps")) {
    return succeeded("server\ninngest\npostgres\nredis\n");
  }
  if (args.includes("up")) {
    return { success: false, code: 1, stdout: "", stderr: "unhealthy" };
  }
  return succeeded();
}

export function grantProofRunner(
  devContainerUid: number,
  permissions: DurableCoreCommandRunner,
): DurableCoreCommandRunner {
  return async (command, args, options) => {
    if (PERMISSION_COMMANDS.includes(command)) {
      return await permissions(command, args, options);
    }
    if (command === "git") {
      return succeeded(args[0] === "status" ? "" : `${REVISION}\n`);
    }
    if (command === "docker") return fakeDocker(args, devContainerUid);
    if (command === "pnpm" && args[0] === "--version") {
      return succeeded(`${PNPM_VERSION}\n`);
    }
    return succeeded();
  };
}
