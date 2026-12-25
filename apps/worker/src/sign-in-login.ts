import { readdir, readFile, stat } from "node:fs/promises";
import process from "node:process";
import { Command, type SpawnedChild } from "@bakery/config/process";
import type { CodingAgentKey } from "@bakery/contracts/coding-agents";
import type { AgentProbeTarget } from "./agent-detection.ts";
import { signalProcessGroup } from "./process-group.ts";
import { SCRIPT_EXECUTABLE } from "./script-executable.ts";

export const SIGN_IN_MARKER_VARIABLE = "BAKERY_SIGN_IN_ATTEMPT";

export type SignInAgentKey = Extract<CodingAgentKey, "claude_code" | "codex">;
export type RemoteLoginKind = "browser" | "device" | "none";

const CLAUDE_PTY_COMMAND =
  'stty cols 4000 rows 50 -echo 2>/dev/null; exec "$BAKERY_SIGN_IN_PROGRAM" auth login';
const CODEX_LOGIN_ARGS = Object.freeze(["login", "--device-auth"]);
const CODEX_HELP_ARGS = Object.freeze(["login", "--help"]);
const DEVICE_AUTH_OPTION = "--device-auth";
const OUTPUT_MAX_BYTES = 64 * 1024;
const PUMP_DRAIN_MS = 500;
const HELP_TIMEOUT_MS = 5_000;
const ENTER_DELAY_MS = 300;
const STOP_GRACE_MS = 1_000;
const STOP_POLL_MS = 50;

const ESCAPE = "\u001b";
const BELL = "\u0007";
const OSC_END = `(?:${BELL}|${ESCAPE}\\\\)`;
const TERMINAL_REWRITES: readonly (readonly [RegExp, string])[] = [
  [
    new RegExp(
      `${ESCAPE}\\]8;[^;]*;([^${BELL}${ESCAPE}]*)${OSC_END}`,
      "g",
    ),
    " $1 ",
  ],
  [new RegExp(`${ESCAPE}\\][^${BELL}${ESCAPE}]*${OSC_END}`, "g"), ""],
  [new RegExp(`${ESCAPE}\\[[0-9;]*[CG]`, "g"), " "],
  [new RegExp(`${ESCAPE}\\[[0-9;]*[ABEFHdf]`, "g"), "\n"],
  [new RegExp(`${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g"), ""],
  [new RegExp(`${ESCAPE}.`, "g"), ""],
  [/\r/g, "\n"],
  [/[^\t\n -~]/g, " "],
];

export function plainTerminalText(raw: string): string {
  return TERMINAL_REWRITES.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    raw,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type ProcessRow = Readonly<{ pid: number; parent: number; group: number }>;

function processRowOfStat(
  pid: number,
  text: string,
): ProcessRow | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const [state, parent, group] = text.slice(close + 2).split(" ");
  if (state === "Z" || state === "X") return null;
  return { pid, parent: Number(parent), group: Number(group) };
}

async function processRows(): Promise<ProcessRow[]> {
  const names = await readdir("/proc").catch(() => [] as string[]);
  const rows = await Promise.all(
    names.filter((name) => /^[0-9]+$/.test(name)).map(async (name) => {
      const text = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
      return processRowOfStat(Number(name), text);
    }),
  );
  return rows.filter((row): row is ProcessRow => row !== null);
}

async function markerOf(pid: number): Promise<string | null> {
  const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(
    () => "",
  );
  const prefix = `${SIGN_IN_MARKER_VARIABLE}=`;
  const entry = environment.split("\0").find((item) => item.startsWith(prefix));
  return entry === undefined ? null : entry.slice(prefix.length);
}

export type SignInProcessSelector = Readonly<{
  rootPid?: () => number | null;
  marked: (marker: string) => boolean;
  graceMs?: number;
}>;

async function signInProcesses(
  selector: SignInProcessSelector,
  knownGroups: Set<number>,
): Promise<ProcessRow[]> {
  const rows = await processRows();
  const root = selector.rootPid?.() ?? null;
  const found = new Set<number>();
  for (const row of rows) {
    if (row.pid === process.pid) continue;
    const marker = await markerOf(row.pid);
    if (
      row.pid === root || knownGroups.has(row.group) ||
      (marker !== null && selector.marked(marker))
    ) found.add(row.pid);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (found.has(row.pid) || !found.has(row.parent)) continue;
      found.add(row.pid);
      grew = true;
    }
  }
  const ownGroup = rows.find((row) => row.pid === process.pid)?.group;
  const selected = rows.filter((row) => found.has(row.pid));
  for (const row of selected) {
    if (row.group > 1 && row.group !== ownGroup) knownGroups.add(row.group);
  }
  return selected;
}

function signalOne(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(pid, signal);
  } catch {
    return;
  }
}

export async function stopSignInProcesses(
  selector: SignInProcessSelector,
): Promise<boolean> {
  const knownGroups = new Set<number>();
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    const deadline = performance.now() + (selector.graceMs ?? STOP_GRACE_MS);
    do {
      const live = await signInProcesses(selector, knownGroups);
      if (live.length === 0) return true;
      for (const row of live) {
        if (knownGroups.has(row.group)) {
          await signalProcessGroup(row.group, signal);
        } else {
          signalOne(row.pid, signal);
        }
      }
      await sleep(STOP_POLL_MS);
    } while (performance.now() < deadline);
  }
  return (await signInProcesses(selector, knownGroups)).length === 0;
}

function boundedCollector(onData: () => void) {
  let text = "";
  const decoder = new TextDecoder();
  return {
    read: () => plainTerminalText(text),
    clear: () => {
      text = "";
    },
    async pump(source: ReadableStream<Uint8Array>): Promise<void> {
      const reader = source.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          text = (text + decoder.decode(value, { stream: true })).slice(
            -OUTPUT_MAX_BYTES,
          );
          onData();
        }
      } catch {
        return;
      } finally {
        reader.releaseLock();
      }
    },
  };
}

export type SignInLogin = Readonly<{
  exited: Promise<number>;
  output(): readonly string[];
  forgetOutput(): void;
  type(line: string): Promise<void>;
  submit(): Promise<void>;
  stop(): Promise<void>;
}>;

export type SignInLoginOptions = Readonly<{
  agentKey: SignInAgentKey;
  target: AgentProbeTarget;
  marker: string;
  onOutput: () => void;
  scriptExecutable?: string;
}>;

export function signInEnvironment(
  target: AgentProbeTarget,
  marker: string,
): Record<string, string> {
  const temporary = process.env.TMPDIR;
  return {
    ...target.environment,
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    ...(temporary === undefined ? {} : { TMPDIR: temporary }),
    TERM: "dumb",
    SHELL: "/bin/sh",
    BROWSER: "/bin/false",
    [SIGN_IN_MARKER_VARIABLE]: marker,
  };
}

function loginCommand(options: SignInLoginOptions) {
  const environment = signInEnvironment(options.target, options.marker);
  if (options.agentKey === "codex") {
    return {
      executable: options.target.executable,
      args: [...CODEX_LOGIN_ARGS],
      environment,
    };
  }
  return {
    executable: options.scriptExecutable ?? SCRIPT_EXECUTABLE,
    args: ["-qfec", CLAUDE_PTY_COMMAND, "/dev/null"],
    environment: {
      ...environment,
      BAKERY_SIGN_IN_PROGRAM: options.target.executable,
    },
  };
}

function spawnIsolated(
  executable: string,
  args: readonly string[],
  cwd: string,
  environment: Record<string, string>,
): SpawnedChild {
  return new Command(executable, {
    args: [...args],
    cwd,
    env: environment,
    clearEnv: true,
    detached: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
}

export function startSignInLogin(options: SignInLoginOptions): SignInLogin {
  const command = loginCommand(options);
  const child = spawnIsolated(
    command.executable,
    command.args,
    options.target.cwd,
    command.environment,
  );
  const stdout = boundedCollector(options.onOutput);
  const stderr = boundedCollector(options.onOutput);
  const pumps = Promise.all([
    stdout.pump(child.stdout),
    stderr.pump(child.stderr),
  ]);
  let running = true;
  const exited = child.status.then(async (status) => {
    running = false;
    await Promise.race([pumps, sleep(PUMP_DRAIN_MS)]);
    return status.code;
  });
  const writer = child.stdin.getWriter();
  const send = async (text: string) => {
    await writer.write(new TextEncoder().encode(text)).catch(() => undefined);
  };
  return {
    exited,
    output: () => [stdout.read(), stderr.read()],
    forgetOutput: () => {
      stdout.clear();
      stderr.clear();
    },
    type: async (line) => {
      await send(line);
      await sleep(ENTER_DELAY_MS);
    },
    submit: () => send("\r"),
    stop: async () => {
      await stopSignInProcesses({
        rootPid: () => running ? child.pid : null,
        marked: (marker) => marker === options.marker,
      });
      void writer.close().catch(() => undefined);
      await Promise.race([exited, sleep(STOP_GRACE_MS)]);
    },
  };
}

async function helpText(target: AgentProbeTarget): Promise<string> {
  const child = spawnIsolated(
    target.executable,
    CODEX_HELP_ARGS,
    target.cwd,
    signInEnvironment(target, "help"),
  );
  const stdout = boundedCollector(() => undefined);
  const stderr = boundedCollector(() => undefined);
  const pumps = Promise.all([
    stdout.pump(child.stdout),
    stderr.pump(child.stderr),
  ]);
  void child.stdin.close().catch(() => undefined);
  const timer = setTimeout(
    () => void signalProcessGroup(child.pid, "SIGKILL"),
    HELP_TIMEOUT_MS,
  );
  try {
    await child.status;
    await Promise.race([pumps, sleep(PUMP_DRAIN_MS)]);
    return `${stdout.read()}\n${stderr.read()}`;
  } finally {
    clearTimeout(timer);
  }
}

export type SignInSupportOptions = Readonly<{
  platform?: NodeJS.Platform;
  scriptExecutable?: string;
  readHelp?: (target: AgentProbeTarget) => Promise<string>;
}>;

export class SignInSupport {
  readonly #options: SignInSupportOptions;
  readonly #known = new Map<string, RemoteLoginKind>();

  constructor(options: SignInSupportOptions = {}) {
    this.#options = options;
  }

  get any(): boolean {
    return this.#known.size > 0;
  }

  async of(target: AgentProbeTarget): Promise<RemoteLoginKind> {
    if ((this.#options.platform ?? process.platform) !== "linux") return "none";
    const key = `${target.agentKey}:${target.executable}`;
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    const kind = await this.#probe(target).catch(() => "none" as const);
    if (kind !== "none") this.#known.set(key, kind);
    return kind;
  }

  async #probe(target: AgentProbeTarget): Promise<RemoteLoginKind> {
    if (target.agentKey === "claude_code") {
      const script = this.#options.scriptExecutable ?? SCRIPT_EXECUTABLE;
      return (await stat(script)).isFile() ? "browser" : "none";
    }
    if (target.agentKey === "codex") {
      const help = await (this.#options.readHelp ?? helpText)(target);
      return help.includes(DEVICE_AUTH_OPTION) ? "device" : "none";
    }
    return "none";
  }
}
