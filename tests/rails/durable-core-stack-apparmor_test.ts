import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { apparmorComposeFiles } from "../helpers/durable-core/apparmor.ts";

const OVERLAY = new URL("../../infra/compose.apparmor.yaml", import.meta.url)
  .pathname;

async function host(
  restriction: string,
  docker: string,
): Promise<{ environment: Record<string, string>; close(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-apparmor-"));
  await writeFile(join(dir, "restrict"), restriction);
  await writeFile(join(dir, "docker"), `#!/bin/sh\n${docker}\n`);
  await chmod(join(dir, "docker"), 0o755);
  return {
    environment: {
      PATH: `${dir}:/usr/bin:/bin`,
      BAKERY_USERNS_RESTRICTION_FILE: join(dir, "restrict"),
    },
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

test("a host that restricts user namespaces and has the profile loaded gets the AppArmor overlay", async () => {
  const restricted = await host("1\n", "exit 0");
  try {
    assertEquals(await apparmorComposeFiles(restricted.environment), [
      "-f",
      OVERLAY,
    ]);
  } finally {
    await restricted.close();
  }
});

test("a host that does not restrict user namespaces gets no overlay and runs no probe", async () => {
  const open = await host("0\n", "echo probed >&2; exit 1");
  try {
    assertEquals(await apparmorComposeFiles(open.environment), []);
  } finally {
    await open.close();
  }
});

test("a restricted host without the profile stops with the named error and the two setup lines", async () => {
  const missing = await host(
    "1\n",
    'echo "docker: Error response from daemon: AppArmor enabled on system but the bakery-server profile could not be loaded" >&2; exit 125',
  );
  try {
    const error = await assertRejects(() =>
      apparmorComposeFiles(missing.environment)
    );
    const message = (error as Error).message;
    assertStringIncludes(message, "STACK_APPARMOR_PROFILE_MISSING");
    assertStringIncludes(
      message,
      "Load it once per host (it stays loaded across reboots):",
    );
    assertStringIncludes(
      message,
      "sudo install -m 0644 ",
    );
    assertStringIncludes(message, "apparmor_parser -r -W");
  } finally {
    await missing.close();
  }
});
