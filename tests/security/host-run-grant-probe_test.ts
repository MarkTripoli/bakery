import { assert, assertEquals } from "@std/assert";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import {
  createDraftIsolation,
  DraftIsolationError,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { DRAFT_LIMITS } from "../../apps/server/src/modules/knowledge/drafts.ts";
import {
  SERVER_DRAFT_SYSTEMD_LAUNCHER,
} from "../../apps/server/src/platform/server-exec.ts";
import {
  EXEC_BOUNDARY,
  RUN_MAIN,
  runMainBoundary,
} from "../helpers/run-main-boundary.ts";

const root = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");

const PROBE = `
import { spawnSync } from "node:child_process";
const attempt = (command, args) => {
  const out = spawnSync(command, args, { env: {}, stdio: ["ignore", "ignore", "ignore"] });
  if (out.error) return out.error.code === "ENOENT" ? "denied" : "error:" + out.error.code;
  return "exit:" + out.status;
};
const [git, systemd, dir, deno] = process.argv.slice(2);
console.log(JSON.stringify({
  sh: attempt("/bin/sh", ["-c", "exit 7"]),
  bash: attempt("/usr/bin/bash", ["-c", "exit 7"]),
  deno: attempt(deno, ["eval", "Deno.exit(7)"]),
  python: attempt("/usr/bin/python3", ["-c", "exit(7)"]),
  unlisted: attempt("/usr/bin/id", []),
  prlimitShell: attempt("/usr/bin/prlimit", ["--", "/bin/sh", "-c", "exit 7"]),
  envShell: attempt("/usr/bin/env", ["/bin/sh", "-c", "exit 7"]),
  timeoutShell: attempt("/usr/bin/timeout", ["5", "/bin/sh", "-c", "exit 7"]),
  gitAliasShell: attempt("/usr/bin/git", ["-c", "alias.x=!exit 7", "x"]),
  gitAlias: attempt(git, ["-c", "alias.x=!true", "x"]),
  gitUploadPack: attempt(git, ["fetch", dir, "https://example.test/r.git", "--upload-pack=sh"]),
  gitExt: attempt(git, ["fetch", dir, "ext::sh -c true", "main"]),
  gitBare: attempt(git, ["is-bare", dir]),
  systemdLink: attempt(systemd, ["link", "/tmp/x.service"]),
  systemdRunAnything: attempt(systemd, ["run", "not-a-uuid", "1"]),
}));
`;

Deno.test("the host server's exec boundary refuses a shell and unlisted binaries, and its launchers cannot be repurposed", async () => {
  const script = await Deno.readTextFile(RUN_MAIN);
  const { serverExecs, launcherExecs } = runMainBoundary(script);
  const scratch = await Deno.makeTempDir({ prefix: "bakery-run-grant-" });
  try {
    const repo = `${scratch}/r.git`;
    const init = await new Deno.Command("/usr/bin/git", {
      args: ["init", "-q", "--bare", repo],
    }).output();
    assertEquals(init.code, 0);
    const probe = `${scratch}/probe.mjs`;
    await Deno.writeTextFile(probe, PROBE);
    const node = realpathSync(
      process.execPath.endsWith("/node")
        ? process.execPath
        : execFileSync("/usr/bin/which", ["node"], { encoding: "utf8" }).trim(),
    );
    const execs = [
      node,
      ...serverExecs,
      ...launcherExecs.filter((path) => existsSync(path)),
    ];
    const git = serverExecs.find((path) => path.endsWith("/git.mjs"))!;
    const systemd = serverExecs.find((path) =>
      path.endsWith("/draft-systemd.mjs")
    )!;
    const output = await new Deno.Command(EXEC_BOUNDARY, {
      args: [
        "--proc",
        ...execs.flatMap((path) => ["--exec", path]),
        "--ro",
        root,
        "--rw",
        scratch,
        "--env",
        "PATH",
        "--",
        node,
        probe,
        git,
        systemd,
        repo,
        `${root}/node_modules/.bin/deno`,
      ],
      env: { PATH: `${dirname(node)}:/usr/bin:/bin` },
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(output.stdout);
    assertEquals(output.code, 0, new TextDecoder().decode(output.stderr));
    assertEquals(JSON.parse(text.trim().split("\n").at(-1)!), {
      sh: "denied",
      bash: "denied",
      deno: "denied",
      python: "denied",
      unlisted: "denied",
      prlimitShell: "exit:127",
      envShell: "exit:127",
      timeoutShell: "exit:127",
      gitAliasShell: "exit:128",
      gitAlias: "exit:64",
      gitUploadPack: "exit:64",
      gitExt: "exit:64",
      gitBare: "exit:0",
      systemdLink: "exit:64",
      systemdRunAnything: "exit:64",
    });
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
});

Deno.test("a draft runs through the systemd launcher, and a host without systemd reports isolation unavailable", async () => {
  const candidate = await createDraftIsolation({ launcher: "systemd" })
    .initialize("through the launcher");
  assertEquals(candidate.text, "through the launcher");

  const directory = await Deno.makeTempDir({ prefix: "bakery-no-systemd-" });
  try {
    const copy = `${directory}/draft-systemd.mjs`;
    const script = (await Deno.readTextFile(SERVER_DRAFT_SYSTEMD_LAUNCHER))
      .replaceAll("/usr/bin/systemd-run", "/nonexistent/systemd-run");
    await Deno.writeTextFile(copy, script);
    await Deno.chmod(copy, 0o700);
    const isolation = createDraftIsolation({
      launcher: "systemd",
      systemdLauncherPath: copy,
    });
    let error: unknown;
    try {
      await isolation.initialize("x");
    } catch (caught) {
      error = caught;
    }
    assert(error instanceof DraftIsolationError, String(error));
    assertEquals(error.kind, "unavailable");
    assertEquals(error.message, "HOST_ISOLATION_UNAVAILABLE");
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("on a host without systemd, bad input is still 64 and only valid calls are 69", async () => {
  const directory = await Deno.makeTempDir({ prefix: "bakery-no-systemd-" });
  try {
    const copy = `${directory}/draft-systemd.mjs`;
    await Deno.writeTextFile(
      copy,
      (await Deno.readTextFile(SERVER_DRAFT_SYSTEMD_LAUNCHER)).replaceAll(
        "/usr/bin/systemd-run",
        "/nonexistent/systemd-run",
      ),
    );
    await Deno.chmod(copy, 0o700);
    const code = async (args: string[]) =>
      (await new Deno.Command(copy, {
        args,
        clearEnv: true,
        stdout: "null",
        stderr: "null",
      }).output()).code;
    assertEquals(await code(["link", "/tmp/x.service"]), 64);
    assertEquals(await code(["run", "not-a-uuid", "1"]), 64);
    assertEquals(await code(["stop", crypto.randomUUID()]), 69);
    assertEquals(await code(["run", crypto.randomUUID(), "1"]), 69);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("dispatch.sh takes no arguments and the systemd launcher only runs under Node", async () => {
  const dispatch = SERVER_DRAFT_SYSTEMD_LAUNCHER.replace(
    "draft-systemd.sh",
    "dispatch.sh",
  );
  for (const args of [["x"], ["eval", "Deno.exit(7)"], ["--allow-all"]]) {
    const { code } = await new Deno.Command(dispatch, {
      args,
      clearEnv: true,
      stdout: "null",
      stderr: "null",
    }).output();
    assertEquals(code, 64, JSON.stringify(args));
  }
  const { code } = await new Deno.Command("/bin/sh", {
    args: [
      "-c",
      `'${SERVER_DRAFT_SYSTEMD_LAUNCHER}' run ${crypto.randomUUID()} 1; exit $?`,
    ],
    clearEnv: true,
    stdout: "null",
    stderr: "null",
  }).output();
  assertEquals(code, 70);
});

Deno.test("the server hands the launcher the per-isolation backstop as its run operand", async () => {
  // The slow-start tests use the raw systemd-run path (they inject a worker);
  // production goes through the launcher, whose own 1-30 check cannot tell 7
  // from 1. A recording stub shows exactly what the server passes.
  const directory = await Deno.makeTempDir({ prefix: "bakery-operand-" });
  try {
    const log = `${directory}/calls`;
    const stub = `${directory}/draft-systemd.sh`;
    await Deno.writeTextFile(
      stub,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexit 69\n`,
    );
    await Deno.chmod(stub, 0o700);
    await createDraftIsolation({
      launcher: "systemd",
      systemdLauncherPath: stub,
    })
      .initialize("x").catch(() => undefined);
    const runs = (await Deno.readTextFile(log)).split("\n").filter((line) =>
      line.startsWith("run ")
    );
    assertEquals(runs.length, 1, runs.join("|"));
    const match =
      /^run [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} (\d+)$/
        .exec(runs[0]);
    assert(match !== null, `launcher got: ${runs[0]}`);
    const expected = Math.ceil(
      (DRAFT_LIMITS.workerStartupMs + DRAFT_LIMITS.workerRuntimeMs) / 1_000,
    ) + 1;
    assertEquals(Number(match[1]), expected);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
