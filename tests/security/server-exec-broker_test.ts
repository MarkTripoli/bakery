import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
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
  SERVER_EXEC_BROKER_VARIABLE,
  SERVER_GIT_LAUNCHER,
} from "../../apps/server/src/platform/server-exec.ts";
import { brokeredGitLauncher } from "../../apps/server/src/modules/delivery/run-branch-push.ts";
import { createServer as createHttpServer } from "node:http";
import {
  checkPluginPackage,
  freezeAuthoringPolicy,
} from "../../apps/server/src/modules/workflows/plugin-authoring/checks.ts";
import { PLUGIN_AUTHORING_KIT_FILES } from "@bakery/contracts/plugin-authoring-kit";
import { frame } from "../../infra/server-exec/broker.mjs";
import { createServer } from "node:net";
import process from "node:process";
import { brokerRequest, startBroker } from "../helpers/exec-broker.ts";

const request = (launcher: unknown, args: unknown, extra = {}) =>
  JSON.stringify({ launcher, args, ...extra });

test("the broker refuses an unlisted launcher, extra keys, unknown or wrong-typed arguments", async () => {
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

test("the broker runs a listed launcher under node and returns its output and exit", async () => {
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

test("an authenticated git operation hands its token through the broker", async () => {
  const token = "ghs_brokeredTokenForThisTestOnly0123456789";
  const presented: string[] = [];
  const server = createHttpServer((incoming, response) => {
    const authorization = incoming.headers.authorization;
    if (authorization === undefined) {
      response.writeHead(401, { "www-authenticate": "Basic realm=git" }).end();
      return;
    }
    presented.push(authorization);
    response.writeHead(403).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const broker = await startBroker();
  const scratch = mkdtempSync(join(tmpdir(), "bakery-broker-auth-"));
  const configured = process.env[SERVER_EXEC_BROKER_VARIABLE];
  process.env[SERVER_EXEC_BROKER_VARIABLE] = broker.socket;
  try {
    const repo = join(scratch, "r.git");
    assertEquals(
      spawnSync("/usr/bin/git", ["init", "-q", "--bare", repo]).status,
      0,
    );
    const listed = await brokeredGitLauncher([
      "ls-remote-auth",
      repo,
      `http://127.0.0.1:${port}/r.git`,
      `127.0.0.1:${port}:127.0.0.1`,
      "refs/heads/main",
    ], token);
    assertEquals(listed.code, 128, new TextDecoder().decode(listed.stderr));
    assert(presented.length > 0);
    assertEquals(presented[0], `Basic ${btoa(`x-access-token:${token}`)}`);
    assert(!new TextDecoder().decode(listed.stderr).includes(token));
  } finally {
    if (configured === undefined) {
      delete process.env[SERVER_EXEC_BROKER_VARIABLE];
    } else {
      process.env[SERVER_EXEC_BROKER_VARIABLE] = configured;
    }
    server.close();
    rmSync(scratch, { recursive: true, force: true });
    await broker.stop();
  }
});

test("a missing broker socket makes the fixed launchers unavailable", async () => {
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

test("the broker runs the draft worker launcher for one uuid and refuses anything else", async () => {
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

test("the broker runs the ancestor check on one path's parent folders only", async () => {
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

test("the broker typechecks one plugin check folder and nothing else", async () => {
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
    assertThrows(() => statSync(join(base, "runner.js")));
    const failed = await check('export const count: number = "one";\n');
    assert(failed.code !== 0);
    assert(new TextDecoder().decode(failed.stdout).includes("TS2322"));
  } finally {
    rmSync(base, { recursive: true });
    await broker.stop();
  }
});

test("a typecheck the host cannot run raises and never becomes the author's diagnostic", async () => {
  const base = mkdtempSync(join(tmpdir(), "bakery-broker-down-"));
  const socket = join(base, "exec.sock");
  const previous = process.env.BAKERY_SERVER_EXEC_BROKER;
  let exit = 0;
  const broker = createServer({ allowHalfOpen: true }, (connection) => {
    connection.on("error", () => undefined);
    connection.resume();
    connection.write(frame(2, "EXEC_BOUNDARY_UNAVAILABLE: no bwrap\n"));
    connection.end(frame(3, JSON.stringify({ code: exit, signal: null })));
  });
  await new Promise<void>((resolve) => broker.listen(socket, resolve));
  process.env.BAKERY_SERVER_EXEC_BROKER = socket;
  const files = {
    "manifest.json": PLUGIN_AUTHORING_KIT_FILES["example/manifest.json"],
    "plugin.json": PLUGIN_AUTHORING_KIT_FILES["example/plugin.json"],
    "job.ts": PLUGIN_AUTHORING_KIT_FILES["example/job.ts"],
  };
  try {
    for (exit of [64, 70]) {
      const error = await assertRejects(
        () =>
          checkPluginPackage(
            files,
            freezeAuthoringPolicy(["state.read", "state.write"]),
          ),
        Error,
      );
      assertEquals(error.message, "the typecheck could not run on this server");
    }
  } finally {
    if (previous === undefined) delete process.env.BAKERY_SERVER_EXEC_BROKER;
    else process.env.BAKERY_SERVER_EXEC_BROKER = previous;
    await new Promise((resolve) => broker.close(resolve));
    rmSync(base, { recursive: true });
  }
});
