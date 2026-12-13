import { stat, writeFile } from "node:fs/promises";
import { makeTempDir } from "./temp.ts";
import { basename, join } from "node:path";
import process from "node:process";
import { commandOutput } from "./command-output.ts";
import { startupProgram } from "./lane-program.ts";

/** A real Git worktree shared by every bounded coding-harness conformance lane. */
export type ScratchRepository = {
  dir: string;
  baseSha: string;
  notesPath: string;
};

export async function gitText(cwd: string, args: string[]): Promise<string> {
  const gitAsResolvedAtLaneStart = startupProgram("git");
  const output = await commandOutput(gitAsResolvedAtLaneStart, { args, cwd });
  if (output.code !== 0) {
    throw new Error(
      `SCRATCH_GIT_FAILED:${new TextDecoder().decode(output.stderr)}`,
    );
  }
  return new TextDecoder().decode(output.stdout).trim();
}

export async function prepareScratchRepository(
  prefix: string,
): Promise<ScratchRepository> {
  const dir = await makeTempDir({ prefix });
  for (
    const args of [
      ["init", "-b", "main", "."],
      ["config", "user.email", "bakery-test@bakery.local"],
      ["config", "user.name", "Bakery Test"],
    ]
  ) {
    await gitText(dir, args);
  }
  // Fixtures (fake executables, state dirs, markers) live beside the repo and
  // must not read as leftover edits to the clean-worktree guard. Ignored files
  // are allowed; any other new file stays visible to the guard and to the published patch.
  await writeFile(
    join(dir, ".git", "info", "exclude"),
    [
      "/fake-*",
      "/operator-*",
      "/state/",
      "/worker-state/",
      "/production-*",
      "/home/",
      "/agent/",
      "/auth-source",
      "/configured-auth",
      "/observed-*",
      "/args.txt",
      "/commands.txt",
      "/env.txt",
      "/prompt.txt",
      "/exec-ran.txt",
      "/pi-*.txt",
      "/session.jsonl",
      "/started",
      "/child*",
      "",
    ].join("\n"),
  );
  const notesPath = join(dir, "notes.txt");
  await writeFile(notesPath, "scratch repository baseline\n");
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-m", "baseline"]);
  return { dir, baseSha: await gitText(dir, ["rev-parse", "HEAD"]), notesPath };
}

/** Returns matching live processes for one harness executable and invocation. */
export async function harnessProcessesAlive(
  executable: string,
  invocation = "",
): Promise<string[]> {
  const name = basename(executable);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedInvocation = invocation.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  const pattern = escapedInvocation.length > 0
    ? `(^|/)${escaped} ${escapedInvocation}( |$)`
    : `(^|/)${escaped}( |$)`;
  const output = await commandOutput("pgrep", { args: ["-a", "-f", pattern] });
  if (output.code !== 0) return [];
  const text = new TextDecoder().decode(output.stdout).trim();
  return text.length === 0 ? [] : text.split("\n");
}

const HARNESS_EXECUTABLE_OVERRIDES: Readonly<
  Record<string, () => string | undefined>
> = {
  claude: () => process.env.BAKERY_CLAUDE_HARNESS_EXECUTABLE,
  codex: () => process.env.BAKERY_CODEX_HARNESS_EXECUTABLE,
  pi: () => process.env.BAKERY_PI_HARNESS_EXECUTABLE,
};

export function harnessExecutablePath(
  name: string,
  fallback = name,
): string {
  const override = Object.hasOwn(HARNESS_EXECUTABLE_OVERRIDES, name)
    ? HARNESS_EXECUTABLE_OVERRIDES[name]!()
    : undefined;
  return override?.trim() || fallback;
}

/** Probes only the configured executable; it never sends a coding prompt. */
export async function harnessAvailable(
  name: string,
  executable = harnessExecutablePath(name),
  /** Variables set over the inherited environment for the version probe. */
  env?: Readonly<Record<string, string>>,
): Promise<string | true> {
  if (executable !== "/" && !executable.includes("/")) {
    try {
      const result = await commandOutput(executable, {
        args: ["--version"],
        ...(env === undefined ? {} : { env }),
      });
      if (!result.success) {
        return `the pinned ${name} CLI (${executable}) is not runnable on this host`;
      }
      return true;
    } catch {
      return `the pinned ${name} CLI (${executable}) is not installed on this host`;
    }
  }
  try {
    await stat(executable);
    return true;
  } catch {
    return `the pinned ${name} executable is missing: ${executable}`;
  }
}

/**
 * Resolves a harness executable without running it. The
 * `BAKERY_<NAME>_HARNESS_EXECUTABLE` override wins; a bare name is looked up
 * through `PATH`. Returns `undefined` when no regular file is found.
 */
export async function resolveHarnessExecutable(
  name: string,
): Promise<string | undefined> {
  const configured = harnessExecutablePath(name);
  const isFile = async (path: string): Promise<boolean> => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };
  if (configured.includes("/")) {
    return await isFile(configured) ? configured : undefined;
  }
  for (const directory of (process.env.PATH ?? "").split(":")) {
    if (directory.length === 0) continue;
    const candidate = join(directory, configured);
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Opt-in gate for real-CLI conformance. Returns `true` only when
 * `BAKERY_PROVIDER_REAL_CLI` lists the harness (`all` or a comma list), the
 * executable resolves, and `setsid <exe> --version` exits zero. Otherwise it
 * returns the reason the case is skipped.
 */
export async function realHarnessGate(name: string): Promise<string | true> {
  const listed = (process.env.BAKERY_PROVIDER_REAL_CLI ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (!listed.includes("all") && !listed.includes(name)) {
    return `BAKERY_PROVIDER_REAL_CLI does not include ${name}`;
  }
  const executable = await resolveHarnessExecutable(name);
  if (executable === undefined) {
    return `the ${name} CLI is not installed on this host`;
  }
  try {
    const probe = await commandOutput("/usr/bin/setsid", {
      args: [executable, "--version"],
    });
    if (!probe.success) {
      return `the ${name} CLI (${executable}) is not runnable on this host`;
    }
  } catch {
    return `the ${name} CLI (${executable}) is not runnable on this host`;
  }
  return true;
}

/** Every captured output record flattened to one searchable string. */
export class CapturingOutputSink {
  readonly records: Array<{ channel: string; text: string }> = [];

  sink(): {
    write: (channel: "stdout" | "stderr", chunk: Uint8Array) => Promise<void>;
    sourceLost: (
      channel: "stdout" | "stderr",
      reason?: string,
    ) => Promise<void>;
  } {
    return {
      write: (channel, chunk) => {
        this.records.push({ channel, text: new TextDecoder().decode(chunk) });
        return Promise.resolve();
      },
      sourceLost: (channel, reason) => {
        this.records.push({ channel, text: `source-lost:${reason ?? ""}` });
        return Promise.resolve();
      },
    };
  }

  text(): string {
    return this.records.map((record) => record.text).join("");
  }
}
