import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { z } from "zod";
import {
  type CodingAgentKey,
  isCodingAgentKey,
} from "@bakery/contracts/coding-agents";
import { contractSchemas } from "../../../packages/contracts/src/contracts.ts";
import {
  type AgentProbeTarget,
  type AgentProgramRunner,
  runAgentProgram,
} from "./agent-detection.ts";
import type { HarnessChildEnvironment } from "./harness-common.ts";
import type { JobAssignment } from "./types.ts";

export const ProviderPlacementListSchema =
  contractSchemas.WorkerProviderPlacementList;
export type ProviderPlacementList = z.infer<typeof ProviderPlacementListSchema>;
export type ProviderPlacement = ProviderPlacementList["placements"][number];

export const ACCOUNT_FOLDER_MODE = 0o700;
const PLACEMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const AGENT_KEYS: readonly CodingAgentKey[] = Object.freeze([
  "claude_code",
  "codex",
  "pi",
]);

const LOGOUT_ARGS: Readonly<Record<CodingAgentKey, readonly string[] | null>> =
  Object.freeze({
    claude_code: Object.freeze(["auth", "logout"]),
    codex: Object.freeze(["logout"]),
    pi: null,
  });

const FOLDER_VARIABLE: Readonly<Record<CodingAgentKey, string>> = Object
  .freeze({
    claude_code: "CLAUDE_CONFIG_DIR",
    codex: "CODEX_HOME",
    pi: "PI_CODING_AGENT_DIR",
  });

type CodingAgentTarget = AgentProbeTarget & { agentKey: CodingAgentKey };

export type AccountFolderFs = Readonly<{
  ensurePrivateDir(path: string): Promise<void>;
  childDirs(path: string): Promise<string[]>;
  isDir(path: string): Promise<boolean>;
  removeDir(path: string): Promise<void>;
}>;

export const nodeAccountFolderFs: AccountFolderFs = Object.freeze({
  async ensurePrivateDir(path: string) {
    await mkdir(path, { recursive: true, mode: ACCOUNT_FOLDER_MODE });
    await chmod(path, ACCOUNT_FOLDER_MODE);
  },
  async childDirs(path: string) {
    try {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) =>
        entry.name
      );
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return [];
      throw error;
    }
  },
  async isDir(path: string) {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  },
  async removeDir(path: string) {
    await rm(path, { recursive: true, force: true });
  },
});

export type AccountFoldersOptions = Readonly<{
  stateDir: string;
  agents: readonly AgentProbeTarget[];
  fs?: AccountFolderFs;
  run?: AgentProgramRunner;
  placements?: (signal: AbortSignal) => Promise<ProviderPlacementList>;
  attemptPlacement?: (assignment: JobAssignment) => Promise<string | null>;
}>;

export function isPlacementId(value: string): boolean {
  return PLACEMENT_ID.test(value);
}

export class AccountFolders {
  readonly #root: string;
  readonly #agents: ReadonlyMap<CodingAgentKey, CodingAgentTarget>;
  readonly #fs: AccountFolderFs;
  readonly #run: AgentProgramRunner;
  readonly #placements:
    | ((signal: AbortSignal) => Promise<ProviderPlacementList>)
    | null;
  readonly #attemptPlacement:
    | ((assignment: JobAssignment) => Promise<string | null>)
    | null;
  #synced: readonly ProviderPlacement[] | null = null;
  #syncTail: Promise<unknown> = Promise.resolve();

  constructor(options: AccountFoldersOptions) {
    this.#root = resolve(options.stateDir, "accounts");
    this.#agents = new Map(
      options.agents.flatMap((agent) =>
        isCodingAgentKey(agent.agentKey)
          ? [[agent.agentKey, { ...agent, agentKey: agent.agentKey }] as const]
          : []
      ),
    );
    this.#fs = options.fs ?? nodeAccountFolderFs;
    this.#run = options.run ?? runAgentProgram;
    this.#placements = options.placements ?? null;
    this.#attemptPlacement = options.attemptPlacement ?? null;
  }

  sync(signal: AbortSignal): Promise<boolean> {
    const run = this.#syncTail.then(() => this.#syncOnce(signal));
    this.#syncTail = run.catch(() => undefined);
    return run;
  }

  async #syncOnce(signal: AbortSignal): Promise<boolean> {
    if (this.#placements === null) return false;
    const list = await this.#placements(signal);
    return await this.apply(list.placements);
  }

  targetFor(
    agentKey: CodingAgentKey,
    placementId: string,
  ): AgentProbeTarget | null {
    const agent = this.#agents.get(agentKey);
    const listed = this.#synced?.some((placement) =>
      placement.id === placementId && placement.agentKey === agentKey &&
      !placement.signedOut
    );
    return agent === undefined || !listed
      ? null
      : this.#targetIn(agent, this.folderOf(agentKey, placementId));
  }

  folderOf(agentKey: CodingAgentKey, placementId: string): string {
    if (!isCodingAgentKey(agentKey) || !isPlacementId(placementId)) {
      throw new Error("ACCOUNT_FOLDER_NAME_INVALID");
    }
    const folder = resolve(this.#root, agentKey, placementId);
    if (!folder.startsWith(this.#root + sep)) {
      throw new Error("ACCOUNT_FOLDER_OUTSIDE_ROOT");
    }
    return folder;
  }

  async apply(placements: readonly ProviderPlacement[]): Promise<boolean> {
    const valid = placements.filter((placement) =>
      isCodingAgentKey(placement.agentKey) && isPlacementId(placement.id)
    );
    let changed = false;
    await this.#fs.ensurePrivateDir(this.#root);
    for (const placement of valid) {
      const folder = this.folderOf(placement.agentKey, placement.id);
      const present = await this.#fs.isDir(folder);
      if (placement.signedOut) {
        if (present) {
          await this.#retire(placement.agentKey, folder);
          changed = true;
        }
        continue;
      }
      await this.#fs.ensurePrivateDir(join(this.#root, placement.agentKey));
      await this.#fs.ensurePrivateDir(folder);
      if (!present) changed = true;
    }
    const listed = new Set(valid.map((placement) => placement.id));
    for (const agentKey of AGENT_KEYS) {
      const names = await this.#fs.childDirs(join(this.#root, agentKey));
      for (const name of names) {
        if (!isPlacementId(name) || listed.has(name)) continue;
        await this.#retire(agentKey, this.folderOf(agentKey, name));
        changed = true;
      }
    }
    const before = this.#synced;
    this.#synced = Object.freeze([...valid]);
    return changed || before === null;
  }

  async accountHomeFor(
    agentKey: CodingAgentKey,
    assignment: JobAssignment,
  ): Promise<string | null> {
    await this.#syncBeforeFirstUse();
    const placements =
      this.#synced?.filter((placement) => placement.agentKey === agentKey) ??
        [];
    if (placements.length === 0) return null;
    const chosenId = this.#attemptPlacement === null
      ? null
      : await this.#attemptPlacement(assignment);
    const chosen = placements.find((placement) =>
      placement.id === chosenId && placement.enabled && !placement.signedOut
    );
    if (chosen === undefined) {
      throw new Error("ACCOUNT_FOLDER_NO_PERMITTED_ACCOUNT");
    }
    return this.folderOf(agentKey, chosen.id);
  }

  readinessHomes(agentKey: CodingAgentKey): string[] | null {
    if (this.#awaitingFirstSync()) return [];
    const placements =
      this.#synced?.filter((placement) => placement.agentKey === agentKey) ??
        [];
    if (placements.length === 0) return null;
    return placements.filter((placement) =>
      placement.enabled && !placement.signedOut
    ).map((placement) => this.folderOf(agentKey, placement.id));
  }

  signInTargets(agentKey: CodingAgentKey): AgentProbeTarget[] | null {
    if (this.#awaitingFirstSync()) return [];
    const placements =
      this.#synced?.filter((placement) => placement.agentKey === agentKey) ??
        [];
    if (placements.length === 0) return null;
    const agent = this.#agents.get(agentKey);
    if (agent === undefined) return [];
    return placements.filter((placement) => !placement.signedOut).map((
      placement,
    ) => this.#targetIn(agent, this.folderOf(agentKey, placement.id)));
  }

  #awaitingFirstSync(): boolean {
    return this.#placements !== null && this.#synced === null;
  }

  async #syncBeforeFirstUse(): Promise<void> {
    if (!this.#awaitingFirstSync()) return;
    try {
      await this.sync(new AbortController().signal);
    } catch {
      throw new Error("ACCOUNT_FOLDER_PLACEMENTS_UNAVAILABLE");
    }
  }

  #targetIn(agent: CodingAgentTarget, folder: string): AgentProbeTarget {
    const environment: HarnessChildEnvironment = {
      HOME: agent.environment.HOME,
      [FOLDER_VARIABLE[agent.agentKey]]: folder,
    };
    return { ...agent, environment };
  }

  async #retire(agentKey: CodingAgentKey, folder: string): Promise<void> {
    const agent = this.#agents.get(agentKey);
    const logout = LOGOUT_ARGS[agentKey];
    if (agent !== undefined && logout !== null) {
      await this.#run(
        this.#targetIn(agent, folder),
        logout,
        false,
        new AbortController().signal,
      );
    }
    await this.#fs.removeDir(folder);
  }
}
