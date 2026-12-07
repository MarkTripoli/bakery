import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import { BROKER, nodeBinary } from "../helpers/exec-broker.ts";

const probe = `
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { startBroker } = await import(process.argv[1]);
const directory = mkdtempSync(join(tmpdir(), "bakery-broker-mode-"));
const socketPath = join(directory, "broker.sock");
const listen = Server.prototype.listen;
const masksAtBind = [];
Server.prototype.listen = function (...args) {
  masksAtBind.push(process.umask());
  return listen.apply(this, args);
};
process.umask(0o000);
const server = await startBroker(socketPath, {});
const mode = statSync(socketPath).mode & 0o777;
const maskAfter = process.umask();
Server.prototype.listen = listen;
await new Promise((resolve) => server.close(resolve));
rmSync(directory, { recursive: true, force: true });
process.stdout.write(JSON.stringify({ masksAtBind, mode, maskAfter }));
`;

test("the broker socket is private from the moment it is bound", () => {
  const result = spawnSync(
    nodeBinary(),
    ["--input-type=module", "--eval", probe, new URL(BROKER, "file://").href],
    { encoding: "utf8" },
  );
  assertEquals(result.status, 0, result.stderr);
  assertEquals(JSON.parse(result.stdout), {
    masksAtBind: [0o177],
    mode: 0o600,
    maskAfter: 0o000,
  });
});
