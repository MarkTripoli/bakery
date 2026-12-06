import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";

export const BROKER =
  new URL("../../infra/server-exec/broker.mjs", import.meta.url)
    .pathname;

export function nodeBinary(): string {
  return process.execPath.endsWith("/node")
    ? process.execPath
    : execFileSync("/usr/bin/which", ["node"], { encoding: "utf8" }).trim();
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
