/** What a lane may spawn: nothing, anything (a bare `--allow-run`), or these. */
export type AllowRun =
  | { kind: "none" }
  | { kind: "any" }
  | { kind: "list"; entries: string[] };

/** Where the lane runner finds what only it knows. */
export type AllowRunContext = {
  denoBinary: string;
  /** The path of a fixed launcher under `infra/server-exec`. */
  serverLauncher: (name: string) => string;
  workerLaunchers: readonly string[];
  /** Whether the owner opted in to a real harness CLI (provider lane only). */
  providerRealCli: boolean;
  typescriptCompiler: string;
};

/** Lanes that run a real stack and so spawn what they start: a bare grant. */
export const BARE_ALLOW_RUN_LANES = [
  "rails",
  "integration",
  "recovery",
  "security",
  "e2e",
  "connected",
] as const;

export const REFUSED_BASENAMES = [
  "sh",
  "bash",
  "dash",
  "zsh",
  "env",
  "deno",
  "systemd-run",
] as const;

export function allowRunFor(lane: string, context: AllowRunContext): AllowRun {
  const { denoBinary, serverLauncher } = context;
  if (lane === "native") return { kind: "any" };
  if ((BARE_ALLOW_RUN_LANES as readonly string[]).includes(lane)) {
    return { kind: "any" };
  }
  if (lane === "unit") {
    return {
      kind: "list",
      entries: [
        "zip",
        "unzip",
        "node",
        "git",
        "/usr/bin/git",
        "/usr/bin/stat",
        "/usr/bin/prlimit",
        "/usr/bin/setsid",
        "/usr/bin/kill",
        "/usr/bin/flock",
        // The server's fixed launchers (infra/server-exec) are how its git and
        // systemd calls run; the unit tests exercise them through the real
        // spawn path, so the lane names them exactly.
        serverLauncher("git.mjs"),
        serverLauncher("draft-systemd.mjs"),
        serverLauncher("dispatch.sh"),
        context.typescriptCompiler,
        ...context.workerLaunchers,
        denoBinary,
      ],
    };
  }
  if (lane === "provider") {
    // Provider conformance runs fixtures only: a stray host binary fails the
    // lane. The owner's opt-in for a real harness CLI widens it to any.
    return context.providerRealCli ? { kind: "any" } : {
      kind: "list",
      entries: [
        "git",
        "/usr/bin/git",
        "/usr/bin/setsid",
        "/usr/bin/kill",
        "/usr/bin/flock",
      ],
    };
  }
  if (lane === "contract") {
    return { kind: "list", entries: ["node"] };
  }
  return { kind: "none" };
}

export function describeAllowRun(grant: AllowRun): string {
  if (grant.kind === "none") return "(none)";
  if (grant.kind === "any") return "(all)";
  return grant.entries.join(",");
}
