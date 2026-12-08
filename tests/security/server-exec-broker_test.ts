import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fixedLauncherCommand,
  pluginTypecheckCommand,
  repositoryAncestorsCommand,
  SERVER_DRAFT_SYSTEMD_LAUNCHER,
  SERVER_GIT_LAUNCHER,
} from "../../apps/server/src/platform/server-exec.ts";
import { brokerRequest, startBroker } from "../helpers/exec-broker.ts";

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

Deno.test("the broker runs the ancestor check on one path's parent folders only", async () => {
  const broker = await startBroker();
  try {
    for (
      const args of [[], ["relative"], ["/tmp/../etc"], ["/tmp/a", "/etc"]]
    ) {
      assertEquals(
        (await brokerRequest(
          broker.socket,
          request("repository-ancestors", args),
        )).refused,
        "BROKER_ARGUMENTS_INVALID",
        JSON.stringify(args),
      );
    }
    const options = { stdout: "piped", stderr: "null" } as const;
    const brokered = await repositoryAncestorsCommand(
      "/usr/share/zoneinfo",
      [],
      options,
      broker.socket,
    ).output();
    const direct = await repositoryAncestorsCommand(
      "/usr/share/zoneinfo",
      ["/", "/usr", "/usr/share"],
      options,
      undefined,
    ).output();
    assertEquals(brokered.code, 0);
    assertEquals(brokered.stdout, direct.stdout);
  } finally {
    await broker.stop();
  }
});

Deno.test("the broker typechecks one plugin check folder and nothing else", async () => {
  const broker = await startBroker();
  const base = realpathSync(mkdtempSync(join(tmpdir(), "bakery-typecheck-")));
  const folder = mkdtempSync(join(base, "bakery-plugin-check-"));
  const link = join(base, "bakery-plugin-check-linked");
  const compiler = new URL(
    "../../apps/server/node_modules/typescript",
    import.meta.url,
  ).pathname;
  const check = async (source: string) => {
    writeFileSync(join(folder, "runner.ts"), source);
    return await pluginTypecheckCommand(
      compiler,
      folder,
      { stdout: "piped", stderr: "piped" },
      broker.socket,
    ).output();
  };
  try {
    writeFileSync(
      join(folder, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, types: [], outDir: base },
        files: ["runner.ts"],
      }),
    );
    symlinkSync(folder, link);
    for (const args of [[base], [folder, "--build"], [`${folder}/..`]]) {
      assertEquals(
        (await brokerRequest(broker.socket, request("plugin-typecheck", args)))
          .refused,
        "BROKER_ARGUMENTS_INVALID",
        JSON.stringify(args),
      );
    }
    const linked = await pluginTypecheckCommand(
      compiler,
      link,
      { stdout: "piped", stderr: "piped" },
      broker.socket,
    ).output();
    assertEquals(linked.code, 64);
    const passed = await check("export const count: number = 1;\n");
    assertEquals(passed.code, 0, new TextDecoder().decode(passed.stderr));
    assertThrows(() => Deno.statSync(join(base, "runner.js")));
    const failed = await check('export const count: number = "one";\n');
    assert(failed.code !== 0);
    assert(new TextDecoder().decode(failed.stdout).includes("TS2322"));
  } finally {
    rmSync(base, { recursive: true });
    await broker.stop();
  }
});
