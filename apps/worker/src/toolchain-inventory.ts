import { basename } from "node:path";
import { reportedToolVersion } from "@bakery/contracts/repository-profile-config";
import { GIT_EXECUTABLE } from "./git-executable.ts";
import { defaultGitSpawn, type GitSpawn, runGit } from "./git-process.ts";
import type { WorkerInventoryComponent } from "./types.ts";

export const TOOLCHAIN_ADAPTER_VERSION = "toolchain-versions-1";
export const TOOL_VERSION_TIMEOUT_MS = 5_000;
export const TOOL_VERSION_REFRESH_MS = 600_000;
const GIT_TOOL_NAME = basename(GIT_EXECUTABLE);
const TOOL_VERSION_WORKING_DIRECTORY = "/";

export type ToolchainInventory = {
  inventoryComponents(observedAt: string): Promise<WorkerInventoryComponent[]>;
};

export function toolchainComponent(
  tool: string,
  version: string,
  observedAt: string,
): WorkerInventoryComponent {
  return {
    componentKey: tool,
    kind: "toolchain",
    actualVersion: version,
    installOwner: "external",
    adapterVersion: TOOLCHAIN_ADAPTER_VERSION,
    observedAt,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
  };
}

export async function installedGitVersion(
  spawn: GitSpawn = defaultGitSpawn,
  executable: string = GIT_EXECUTABLE,
): Promise<string | null> {
  try {
    const result = await runGit(
      spawn,
      executable,
      TOOL_VERSION_WORKING_DIRECTORY,
      ["--version"],
      TOOL_VERSION_TIMEOUT_MS,
    );
    if (result === "aborted" || result.code !== 0) return null;
    return reportedToolVersion(result.stdout);
  } catch {
    return null;
  }
}

export function createToolchainInventory(options: {
  readGitVersion?: () => Promise<string | null>;
  monotonicNow?: () => number;
} = {}): ToolchainInventory {
  const readGitVersion = options.readGitVersion ?? installedGitVersion;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  let cached: { version: string | null; readAtMs: number } | null = null;
  return {
    async inventoryComponents(observedAt) {
      const now = monotonicNow();
      if (
        cached === null || now - cached.readAtMs >= TOOL_VERSION_REFRESH_MS
      ) {
        cached = { version: await readGitVersion(), readAtMs: now };
      }
      return cached.version === null
        ? []
        : [toolchainComponent(GIT_TOOL_NAME, cached.version, observedAt)];
    },
  };
}
