import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { connect } from "node:net";

export const BROKER =
  new URL("../../infra/server-exec/broker.mjs", import.meta.url)
    .pathname;

function realNode(candidate: string): string | undefined {
  try {
    accessSync(candidate, constants.X_OK);
    const resolved = realpathSync(candidate);
    return basename(resolved) === "node" ? resolved : undefined;
  } catch {
    return undefined;
  }
}

export function nodeBinary(): string {
  const own = realNode(process.execPath);
  if (own !== undefined) return own;
  for (const directory of (process.env.PATH ?? "").split(":")) {
    if (!directory.startsWith("/")) continue;
    const found = realNode(join(directory, "node"));
    if (found !== undefined) return found;
  }
  throw new Error(
    "NODE_BINARY_NOT_FOUND: no executable named node on PATH resolves to a node binary",
  );
}

export async function startBroker(): Promise<
  { socket: string; stop(): Promise<void> }
> {
  const directory = mkdtempSync(join(tmpdir(), "bakery-broker-"));
  const socket = join(directory, "exec.sock");
  const child = spawn(nodeBinary(), [BROKER, socket], {
    env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/nonexistent" },
    stdio: "ignore",
  });
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve())
  );
  for (let attempt = 0; attempt < 100 && !existsSync(socket); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!existsSync(socket)) throw new Error("BROKER_DID_NOT_START");
  return {
    socket,
    stop: async () => {
      child.kill("SIGTERM");
      await exited;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export type BrokerReply = {
  refused?: string;
  code?: number | null;
  stdout: string;
};

export function brokerRequest(
  socket: string,
  header: string,
): Promise<BrokerReply> {
  return new Promise((resolve, reject) => {
    const client = connect(socket);
    let buffer = Buffer.alloc(0);
    const reply: BrokerReply = { stdout: "" };
    client.on("error", reject);
    client.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (
        buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)
      ) {
        const type = buffer.readUInt8(0);
        const body = buffer.subarray(5, 5 + buffer.readUInt32BE(1)).toString();
        buffer = buffer.subarray(5 + buffer.readUInt32BE(1));
        if (type === 1) reply.stdout += body;
        if (type === 3) reply.code = JSON.parse(body).code;
        if (type === 4) reply.refused = JSON.parse(body).refused;
      }
    });
    client.on("close", () => resolve(reply));
    client.end(header + "\n");
  });
}
