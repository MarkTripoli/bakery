import { assert, assertEquals, assertRejects } from "@std/assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fixedLauncherCommand,
  SERVER_DRAFT_SYSTEMD_LAUNCHER,
  SERVER_GIT_LAUNCHER,
} from "../../apps/server/src/platform/server-exec.ts";
import {
  brokerRequest,
  nodeBinary,
  startBroker,
} from "../helpers/exec-broker.ts";

const request = (launcher: unknown, args: unknown, extra = {}) =>
  JSON.stringify({ launcher, args, ...extra });

Deno.test("the broker refuses an unlisted launcher, extra keys, unknown or wrong-typed arguments", async () => {
  const broker = await startBroker();
  try {
    const refused = async (header: string) =>
      (await brokerRequest(broker.socket, header)).refused;
    assertEquals(
      await refused(request("sh", ["-c", "true"])),
      "BROKER_LAUNCHER_UNKNOWN",
    );
    assertEquals(
      await refused(request("/usr/bin/git", ["is-bare", "/tmp"])),
      "BROKER_LAUNCHER_UNKNOWN",
    );
    assertEquals(
      await refused(request("git", ["is-bare", "/tmp"], { env: {} })),
      "BROKER_REQUEST_INVALID",
    );
    assertEquals(await refused("not json"), "BROKER_REQUEST_INVALID");
    assertEquals(
      await refused(request("git", ["is-bare", "/tmp", "extra"])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("git", ["alias", "/tmp"])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("git", ["is-bare", 7])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("git", "is-bare /tmp")),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("git", ["is-bare", "relative"])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("draft-systemd", ["run", "not-a-uuid", "1"])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(
        request("draft-systemd", ["run", crypto.randomUUID(), "31"]),
      ),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(request("draft-systemd", ["link", "/tmp/x.service"])),
      "BROKER_ARGUMENTS_INVALID",
    );
    assertEquals(
      await refused(
        request("artifact-probe", [crypto.randomUUID(), "--eval=1"]),
      ),
      "BROKER_ARGUMENTS_INVALID",
    );
  } finally {
    await broker.stop();
  }
});

Deno.test("the broker runs a listed launcher under node and returns its output and exit", async () => {
  const broker = await startBroker();
  const scratch = mkdtempSync(join(tmpdir(), "bakery-broker-git-"));
  try {
    const repo = join(scratch, "r.git");
    assertEquals(
      spawnSync("/usr/bin/git", ["init", "-q", "--bare", repo]).status,
      0,
    );
    const bare = await brokerRequest(
      broker.socket,
      request("git", ["is-bare", repo]),
    );
    assertEquals(bare, { stdout: "true\n", code: 0 });
    const ext = await brokerRequest(
      broker.socket,
      request("git", ["fetch", repo, "ext::sh -c true", "main"]),
    );
    assert(ext.code !== 0, JSON.stringify(ext));
    const output = await fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
      args: ["is-bare", repo],
      stdout: "piped",
      stderr: "piped",
    }, broker.socket).output();
    assertEquals(output.code, 0);
    assertEquals(new TextDecoder().decode(output.stdout), "true\n");
    const refusedCall = await fixedLauncherCommand(
      SERVER_DRAFT_SYSTEMD_LAUNCHER,
      {
        args: ["link", "/tmp/x.service"],
      },
      broker.socket,
    ).output();
    assertEquals(refusedCall.code, 64);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    await broker.stop();
  }
});

Deno.test("a missing broker socket makes the fixed launchers unavailable", async () => {
  const command = fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
    args: ["is-bare", "/tmp"],
  }, "/nonexistent/exec.sock");
  let error: unknown;
  try {
    command.spawn();
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof Error);
  assertEquals((error as { code?: string }).code, "ENOENT");
  await assertRejects(() => command.output());
});

Deno.test("run-main.sh exits 70 when the broker cannot start", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-broker-fail-"));
  try {
    const fake = join(scratch, "node");
    spawnSync("/bin/sh", [
      "-c",
      `printf '#!/bin/sh\\nexit 1\\n' > '${fake}' && chmod 700 '${fake}'`,
    ]);
    const run = spawnSync("/usr/bin/bash", [
      new URL("../../apps/server/scripts/run-main.sh", import.meta.url)
        .pathname,
    ], {
      cwd: new URL("../../apps/server/", import.meta.url).pathname,
      env: { PATH: `${scratch}:/usr/bin:/bin`, TMPDIR: scratch },
      encoding: "utf8",
    });
    assertEquals(run.status, 70, run.stderr);
    assert(nodeBinary().length > 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

Deno.test("the broker runs the draft worker launcher for one uuid and refuses anything else", async () => {
  const broker = await startBroker();
  try {
    for (
      const args of [
        [],
        ["not-a-uuid"],
        [crypto.randomUUID(), "extra"],
        ["--eval=1"],
      ]
    ) {
      assertEquals(
        (await brokerRequest(broker.socket, request("draft-worker", args)))
          .refused,
        "BROKER_ARGUMENTS_INVALID",
        JSON.stringify(args),
      );
    }
    const accepted = await brokerRequest(
      broker.socket,
      request("draft-worker", [crypto.randomUUID()]),
    );
    assertEquals(accepted.refused, undefined);
    assert(typeof accepted.code === "number", JSON.stringify(accepted));
  } finally {
    await broker.stop();
  }
});
