import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type McpStdioLaunchSpec,
  McpStdioLaunchSpecSchema,
} from "@bakery/contracts/mcp-capabilities";

export const STDIO_SANDBOX_EXECUTABLE = "/usr/bin/bwrap";
export const STDIO_SANDBOX_COMMAND = "/opt/bakery-mcp/server";
const PROTOCOL_VERSION = "2026-07-28";
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_COMMAND_BYTES = 256 * 1024 * 1024;
const COPY_CHUNK_BYTES = 1024 * 1024;
const MAX_PAGES = 20;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const SHA256 = /^[0-9a-f]{64}$/;
const STDIO_ENVIRONMENT = Object.freeze({
  PATH: "/usr/bin:/bin",
  HOME: "/tmp",
  LANG: "C.UTF-8",
});

export const StdioLaunchSpecSchema = McpStdioLaunchSpecSchema;
export type StdioLaunchSpec = McpStdioLaunchSpec;

export type StdioIsolation = "sandbox" | "allowlisted";

export class StdioMcpError extends Error {
  readonly code: string;
  readonly diagnostic?: string;
  readonly requestWritten: boolean;
  constructor(
    code: string,
    diagnostic?: string,
    requestWritten = true,
  ) {
    super(code);
    this.code = code;
    this.diagnostic = diagnostic;
    this.requestWritten = requestWritten;

    this.name = "StdioMcpError";
  }
}

export function parseStdioAllowlist(value: string | undefined): string[] {
  const entries = (value ?? "").split(",").map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  for (const entry of entries) {
    if (!SHA256.test(entry)) {
      throw new Error("BAKERY_WORKER_MCP_STDIO_ALLOWLIST_INVALID");
    }
  }
  return [...new Set(entries)];
}

export function stdioIsolation(
  spec: Pick<StdioLaunchSpec, "artifactDigest">,
  allowlist: readonly string[],
): StdioIsolation {
  return allowlist.includes(spec.artifactDigest) ? "allowlisted" : "sandbox";
}

export function stdioSandboxArguments(
  pinnedCopy: string,
  args: readonly string[],
): string[] {
  return [
    "--unshare-user",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--unshare-net",
    "--unshare-cgroup-try",
    "--die-with-parent",
    "--new-session",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--symlink",
    "usr/bin",
    "/sbin",
    "--ro-bind-try",
    "/etc/ld.so.cache",
    "/etc/ld.so.cache",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/opt/bakery-mcp",
    "--ro-bind",
    pinnedCopy,
    STDIO_SANDBOX_COMMAND,
    "--chdir",
    "/tmp",
    "--",
    STDIO_SANDBOX_COMMAND,
    ...args,
  ];
}

export function stdioWorkDir(stateDir: string): string {
  return join(stateDir, "mcp-stdio");
}

export function stdioInstalledCopy(workDir: string, digest: string): string {
  return join(workDir, digest, "server");
}

async function hashRegularFile(
  source: string,
  consume: (chunk: Uint8Array) => Promise<void> = () => Promise.resolve(),
): Promise<string> {
  let input: FileHandle;
  try {
    input = await open(source, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    throw new StdioMcpError("STDIO_MCP_COMMAND_MISSING");
  }
  try {
    const info = await input.stat();
    if (!info.isFile()) throw new StdioMcpError("STDIO_MCP_COMMAND_NOT_A_FILE");
    if (info.size > MAX_COMMAND_BYTES) {
      throw new StdioMcpError("STDIO_MCP_COMMAND_TOO_LARGE");
    }
    const hash = createHash("sha256");
    const buffer = new Uint8Array(COPY_CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return hash.digest("hex");
      total += bytesRead;
      if (total > MAX_COMMAND_BYTES) {
        throw new StdioMcpError("STDIO_MCP_COMMAND_TOO_LARGE");
      }
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await consume(chunk);
    }
  } finally {
    await input.close();
  }
}

async function copyAndHash(source: string, target: string): Promise<string> {
  let output: FileHandle | undefined;
  const openOutput = async () => output ??= await open(target, "wx", 0o600);
  try {
    const digest = await hashRegularFile(source, async (chunk) => {
      const file = await openOutput();
      let written = 0;
      while (written < chunk.length) {
        written += (await file.write(chunk, written)).bytesWritten;
      }
    });
    await openOutput();
    return digest;
  } finally {
    await output?.close();
  }
}

export async function installStdioPrograms(
  options: Readonly<{
    programs: readonly string[];
    allowlist: readonly string[];
    workDir: string;
  }>,
): Promise<void> {
  await rm(options.workDir, { recursive: true, force: true });
  await mkdir(options.workDir, { recursive: true, mode: 0o700 });
  for (const program of options.programs) {
    const staging = await mkdtemp(join(options.workDir, "bakery-mcp-"));
    try {
      const copy = join(staging, "server");
      const digest = await copyAndHash(program, copy);
      if (!options.allowlist.includes(digest)) continue;
      await chmod(copy, 0o500);
      const installed = stdioInstalledCopy(options.workDir, digest);
      await mkdir(dirname(installed), { recursive: true, mode: 0o700 });
      await rename(copy, installed);
    } catch (error) {
      throw new Error(
        `BAKERY_WORKER_MCP_STDIO_PROGRAMS_INVALID: ${program}`,
        { cause: error },
      );
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

async function installedCopy(
  workDir: string,
  digest: string,
): Promise<string> {
  const path = stdioInstalledCopy(workDir, digest);
  const found = await hashRegularFile(path).catch(() => undefined);
  if (found !== digest) {
    throw new StdioMcpError("STDIO_MCP_PROGRAM_NOT_INSTALLED");
  }
  return path;
}

export type PinnedStdioCommand = Readonly<{
  path: string;
  directory: string;
  isolation: StdioIsolation;
  executable: string;
  args: readonly string[];
}>;

export async function pinStdioCommand(
  spec: StdioLaunchSpec,
  options: Readonly<{ allowlist: readonly string[]; workDir?: string }>,
): Promise<PinnedStdioCommand> {
  if (options.workDir !== undefined) {
    await mkdir(options.workDir, { recursive: true, mode: 0o700 });
  }
  const directory = await mkdtemp(
    join(options.workDir ?? tmpdir(), "bakery-mcp-"),
  );
  let path = join(directory, "server");
  const isolation = stdioIsolation(spec, options.allowlist);
  try {
    const digest = await copyAndHash(spec.command, path);
    if (digest !== spec.artifactDigest) {
      throw new StdioMcpError("STDIO_MCP_ARTIFACT_MISMATCH");
    }
    await chmod(path, 0o500);
    if (isolation === "allowlisted" && options.workDir !== undefined) {
      path = await installedCopy(options.workDir, spec.artifactDigest);
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return Object.freeze({
    path,
    directory,
    isolation,
    executable: isolation === "sandbox" ? STDIO_SANDBOX_EXECUTABLE : path,
    args: Object.freeze(
      isolation === "sandbox"
        ? stdioSandboxArguments(path, spec.args)
        : [...spec.args],
    ),
  });
}

export type StdioListedTools = Readonly<{
  protocolVersion: string;
  tools: readonly unknown[];
}>;

export type StdioMcpServer = Readonly<{
  isolation: StdioIsolation;
  protocolVersion: string;
  listTools(signal?: AbortSignal): Promise<StdioListedTools>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ content: unknown[]; isError: boolean }>;
  exited: Promise<void>;
  close(): Promise<void>;
}>;

function parseProtocolMessage(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

const ignoreBrokenPipe = () => undefined;

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

export async function launchStdioMcpServer(
  spec: StdioLaunchSpec,
  options: Readonly<{
    allowlist: readonly string[];
    workDir?: string;
    requestTimeoutMs?: number;
    signal?: AbortSignal;
  }>,
): Promise<StdioMcpServer> {
  const pinned = await pinStdioCommand(spec, options);
  let child: ChildProcess;
  try {
    child = spawn(pinned.executable, [...pinned.args], {
      env: { ...STDIO_ENVIRONMENT },
      cwd: pinned.isolation === "sandbox" ? "/" : pinned.directory,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    await rm(pinned.directory, { recursive: true, force: true });
    throw new StdioMcpError("STDIO_MCP_LAUNCH_FAILED");
  }
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let buffered = "";
  let stderr = "";
  let exited: Error | null = null;
  let closed = false;

  const failAll = (error: Error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };
  const isRunning = () => exited === null && child.stdin !== null;
  const write = (message: Record<string, unknown>) => {
    if (!isRunning() || child.stdin === null) {
      throw exited ?? new StdioMcpError("STDIO_MCP_EXITED");
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const onMessage = (message: Record<string, unknown>) => {
    const id = message.id;
    if (typeof message.method === "string") {
      if (id !== undefined && id !== null && isRunning()) {
        write({ id, error: { code: -32601, message: "Method not found." } });
      }
      return;
    }
    if (typeof id !== "number") return;
    const waiter = pending.get(id);
    if (waiter === undefined) return;
    pending.delete(id);
    waiter.resolve(message);
  };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    buffered += chunk;
    if (buffered.length > MAX_LINE_BYTES && !buffered.includes("\n")) {
      exited = new StdioMcpError("STDIO_MCP_MESSAGE_TOO_LARGE");
      failAll(exited);
      child.kill("SIGKILL");
      return;
    }
    let newline: number;
    while ((newline = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line === "") continue;
      const message = parseProtocolMessage(line);
      if (message !== null) onMessage(message);
    }
  });
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk: string) => {
    if (stderr.length < MAX_STDERR_BYTES) {
      stderr = (stderr + chunk).slice(0, MAX_STDERR_BYTES);
    }
  });
  const exit = new Promise<void>((resolve) => {
    child.once("close", () => {
      exited ??= new StdioMcpError("STDIO_MCP_EXITED", stderr);
      failAll(exited);
      resolve();
    });
    child.once("error", (error) => {
      exited ??= new StdioMcpError("STDIO_MCP_LAUNCH_FAILED", error.message);
      failAll(exited);
      resolve();
    });
  });
  child.stdin!.on("error", ignoreBrokenPipe);

  const close = async () => {
    if (closed) return;
    closed = true;
    if (exited === null) {
      child.stdin?.end();
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      await exit;
      clearTimeout(timer);
    }
    await rm(pinned.directory, { recursive: true, force: true });
  };
  options.signal?.addEventListener("abort", () => void close(), { once: true });

  const request = (
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const id = nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new StdioMcpError("STDIO_MCP_TIMEOUT"));
      }, timeoutMs);
      const abort = () => {
        pending.delete(id);
        clearTimeout(timer);
        reject(new StdioMcpError("STDIO_MCP_ABORTED"));
      };
      if (signal?.aborted) {
        clearTimeout(timer);
        reject(new StdioMcpError("STDIO_MCP_ABORTED", undefined, false));
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          if (message.error !== undefined) {
            reject(new StdioMcpError("STDIO_MCP_SERVER_ERROR"));
            return;
          }
          const result = message.result;
          if (!result || typeof result !== "object" || Array.isArray(result)) {
            reject(new StdioMcpError("STDIO_MCP_INVALID_RESPONSE"));
            return;
          }
          resolve(result as Record<string, unknown>);
        },
        reject: (error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      try {
        write({ id, method, params });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        reject(
          error instanceof StdioMcpError
            ? new StdioMcpError(error.code, error.diagnostic, false)
            : new StdioMcpError("STDIO_MCP_EXITED", undefined, false),
        );
      }
    });
  };

  let protocolVersion: string;
  try {
    const init = await request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bakery", version: "1" },
    }, options.signal);
    if (
      typeof init.protocolVersion !== "string" || init.protocolVersion === ""
    ) throw new StdioMcpError("STDIO_MCP_INVALID_RESPONSE");
    protocolVersion = init.protocolVersion;
    write({ method: "notifications/initialized" });
  } catch (error) {
    await close();
    throw error;
  }

  return Object.freeze({
    isolation: pinned.isolation,
    protocolVersion,
    async listTools(signal?: AbortSignal) {
      const tools: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const listed = await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        );
        if (!Array.isArray(listed.tools)) {
          throw new StdioMcpError("STDIO_MCP_INVALID_RESPONSE");
        }
        tools.push(...listed.tools);
        const next = listed.nextCursor;
        if (typeof next !== "string" || next === "") {
          return { protocolVersion, tools };
        }
        cursor = next;
      }
      throw new StdioMcpError("STDIO_MCP_TOO_MANY_PAGES");
    },
    async callTool(name, args, signal) {
      const result = await request(
        "tools/call",
        { name, arguments: args },
        signal,
      );
      return {
        content: Array.isArray(result.content) ? result.content : [],
        isError: result.isError === true,
      };
    },
    exited: exit,
    close,
  });
}
