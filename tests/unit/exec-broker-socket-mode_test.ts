import { assertEquals } from "@std/assert";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

Deno.test("the broker socket is private from the moment it is bound", async () => {
  const { startBroker } = await import(
    new URL("../../infra/server-exec/broker.mjs", import.meta.url).href
  );
  const directory = await mkdtemp(join(tmpdir(), "bakery-broker-mode-"));
  const socketPath = join(directory, "broker.sock");
  const listen = Server.prototype.listen;
  const masksAtBind: number[] = [];
  Server.prototype.listen = function (
    this: Server,
    ...args: Parameters<Server["listen"]>
  ) {
    const mask = process.umask();
    masksAtBind.push(mask);
    return listen.apply(this, args);
  } as Server["listen"];
  const previous = process.umask(0o000);
  let server: Server | undefined;
  try {
    server = await startBroker(socketPath, {});
    assertEquals(masksAtBind, [0o177]);
    assertEquals((await stat(socketPath)).mode & 0o777, 0o600);
    assertEquals(process.umask(), 0o000);
  } finally {
    Server.prototype.listen = listen;
    process.umask(previous);
    await new Promise<void>((resolve) => {
      if (server === undefined) resolve();
      else server.close(() => resolve());
    });
    await rm(directory, { recursive: true, force: true });
  }
});
