import type { SpawnedChild } from "@bakery/config/process";
import { spawnHarnessProcess } from "./harness-common.ts";
import { killHarnessProcessGroup } from "./process-group.ts";
import type { AgentProbeTarget } from "./agent-detection.ts";
import workerPackage from "../package.json" with { type: "json" };

export const ACP_PROTOCOL_VERSION = 1;
export const ACP_HANDSHAKE_TIMEOUT_MS = 5_000;
export const ACP_CLIENT_VERSION: string = workerPackage.version;
const ACP_HANDSHAKE_REQUEST_ID = 1;
const ACP_HANDSHAKE_MAX_BYTES = 65_536;

export type AcpHandshake = (
  target: AgentProbeTarget,
  launchArgs: readonly string[],
  signal: AbortSignal,
) => Promise<boolean>;

export function acpInitializeRequest(): string {
  return `${
    JSON.stringify({
      jsonrpc: "2.0",
      id: ACP_HANDSHAKE_REQUEST_ID,
      method: "initialize",
      params: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: "bakery-worker",
          title: "Bakery worker",
          version: ACP_CLIENT_VERSION,
        },
      },
    })
  }\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function acpInitializeAccepted(line: string): boolean | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(message) || message.id !== ACP_HANDSHAKE_REQUEST_ID) {
    return null;
  }
  if (!isRecord(message.result)) return false;
  return message.result.protocolVersion === ACP_PROTOCOL_VERSION;
}

async function firstAnswer(
  stdout: ReadableStream<Uint8Array>,
): Promise<boolean> {
  const decoder = new TextDecoder();
  let pending = "";
  let seen = 0;
  for await (const chunk of stdout) {
    seen += chunk.byteLength;
    if (seen > ACP_HANDSHAKE_MAX_BYTES) return false;
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const verdict = acpInitializeAccepted(line.trim());
      if (verdict !== null) return verdict;
    }
  }
  return false;
}

export async function runAcpHandshake(
  target: AgentProbeTarget,
  launchArgs: readonly string[],
  signal: AbortSignal,
  timeoutMs = ACP_HANDSHAKE_TIMEOUT_MS,
): Promise<boolean> {
  if (signal.aborted) return false;
  let child: SpawnedChild;
  try {
    child = await spawnHarnessProcess({
      executable: target.executable,
      args: launchArgs,
      cwd: target.cwd,
      environment: target.environment,
    });
  } catch {
    return false;
  }
  const drain = new AbortController();
  const stderr = child.stderr.pipeTo(new WritableStream(), {
    signal: drain.signal,
  }).catch(() => undefined);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  const abort = () => stop.abort();
  signal.addEventListener("abort", abort, { once: true });
  const stopped = new Promise<boolean>((resolve) => {
    stop.signal.addEventListener("abort", () => resolve(false), {
      once: true,
    });
  });
  try {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(acpInitializeRequest()));
    writer.releaseLock();
    return await Promise.race([
      firstAnswer(child.stdout).catch(() => false),
      stopped,
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    await killHarnessProcessGroup(child).catch(() => undefined);
    await child.stdin.close().catch(() => undefined);
    await child.status.catch(() => undefined);
    drain.abort();
    await stderr;
  }
}
