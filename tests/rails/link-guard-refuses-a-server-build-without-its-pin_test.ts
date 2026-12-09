import { test } from "node:test";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  BUILD_TRUST_MISSING_EXIT,
  linuxLinkScript,
} from "../../packages/worker-bootstrap/src/service-link.ts";

const run = promisify(execFile);
const SOURCE = "/home/someone/.local/share/bakery-worker";
const SOURCE_PIN = `'${SOURCE}/trust/build-trust.json'`;

async function guardExit(directory: string): Promise<number> {
  const script = linuxLinkScript(
    {
      version: 1,
      enrollmentId: null,
      serverOrigin: "http://127.0.0.1:8787",
      organizationName: "Acme",
      name: "box",
      os: "linux",
      architecture: "x64",
      slots: 1,
      capabilities: [],
      boundAt: "2026-12-09T00:00:00.000Z",
    } as never,
    SOURCE,
    "/usr/bin/node",
    null,
    true,
  );
  const guard = script.split("\n").find((line) =>
    line.startsWith(`[ -f ${SOURCE_PIN} ]`)
  );
  assert(guard !== undefined, script);
  const file = join(directory, "guard");
  await writeFile(
    file,
    "#!/bin/sh\nset -eu\n" +
      guard!.replace(SOURCE_PIN, `'${directory}/build-trust.json'`) +
      "\n",
  );
  await chmod(file, 0o755);
  return await run(file, [], { env: { PATH: "/usr/bin:/bin" } }).then(
    () => 0,
    (error: { code?: number }) => error.code ?? -1,
  );
}

test("the link guard exits 85 without the pin and passes once the pin is there", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bakery-link-pin-"));
  try {
    assertEquals(await guardExit(directory), BUILD_TRUST_MISSING_EXIT);
    await writeFile(join(directory, "build-trust.json"), "{}");
    assertEquals(await guardExit(directory), 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
