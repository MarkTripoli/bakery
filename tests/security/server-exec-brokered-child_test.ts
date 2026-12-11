import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { Buffer } from "node:buffer";
import { getEventListeners } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brokeredChild } from "../../apps/server/src/platform/server-exec.ts";

const FRAME_EXIT = 3;

function exitFrame(
  exit: Readonly<{ code: number | null; signal: string | null }>,
) {
  const body = Buffer.from(JSON.stringify(exit), "utf8");
  const header = Buffer.alloc(5);
  header.writeUInt8(FRAME_EXIT, 0);
  header.writeUInt32BE(body.byteLength, 1);
  return Buffer.concat([header, body]);
}

async function withBroker(
  exit: Readonly<{ code: number | null; signal: string | null }>,
  run: (socketPath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-broker-"));
  const socketPath = join(directory, "broker.sock");
  const server = createServer((socket: Socket) => {
    socket.on("error", () => undefined);
    socket.once("data", () => socket.end(exitFrame(exit)));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await run(socketPath);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

const quiet = { stdin: "null", stdout: "piped", stderr: "piped" } as const;

test("a brokered child killed by a signal reports 128 plus the signal number", async () => {
  await withBroker({ code: null, signal: "SIGTERM" }, async (socketPath) => {
    const result = await brokeredChild(socketPath, "launcher", {}, quiet)
      .output();
    assertEquals(result.code, 143);
    assertEquals(result.signal, "SIGTERM");
    assertEquals(result.success, false);
  });
});

test("a finished brokered child stops listening to its abort signal", async () => {
  await withBroker({ code: 0, signal: null }, async (socketPath) => {
    const abort = new AbortController();
    const result = await brokeredChild(
      socketPath,
      "launcher",
      { signal: abort.signal },
      quiet,
    ).output();
    assertEquals(result.code, 0);
    assertEquals(getEventListeners(abort.signal, "abort").length, 0);
  });
});
