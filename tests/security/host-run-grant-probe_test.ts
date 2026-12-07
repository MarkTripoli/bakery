import { assert, assertEquals } from "@std/assert";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import {
  createDraftIsolation,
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
import { nodeBinary, startBroker } from "../helpers/exec-broker.ts";
import { initializeUnderNode } from "../helpers/draft-isolation-under-node.ts";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { text as readText } from "node:stream/consumers";
import process from "node:process";

const root = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");

const PROBE = `
import { spawnSync } from "node:child_process";
import { connect } from "node:net";
const attempt = (command, args) => {
  const out = spawnSync(command, args, { env: {}, stdio: ["ignore", "ignore", "ignore"] });
  if (out.error) return out.error.code === "ENOENT" ? "denied" : "error:" + out.error.code;
  return "exit:" + out.status;
};
const ask = (socket, header) => new Promise((resolve) => {
  const client = connect(socket);
  let data = Buffer.alloc(0);
  client.on("error", (error) => resolve("error:" + error.code));
  client.on("data", (chunk) => data = Buffer.concat([data, chunk]));
  client.on("close", () => {
    const type = data[0];
    const body = data.subarray(5).toString();
    resolve(type === 4 ? JSON.parse(body).refused : "frame:" + type);
  });
  client.end(header + "\\n");
});
const [git, systemd, probe, deno, socket] = process.argv.slice(2);
console.log(JSON.stringify({
  sh: attempt("/bin/sh", ["-c", "exit 7"]),
  bash: attempt("/usr/bin/bash", ["-c", "exit 7"]),
  deno: attempt(deno, ["eval", "Deno.exit(7)"]),
  python: attempt("/usr/bin/python3", ["-c", "exit(7)"]),
  unlisted: attempt("/usr/bin/id", []),
  git: attempt("/usr/bin/git", ["-c", "alias.x=!exit 7", "x"]),
  systemdRun: attempt("/usr/bin/systemd-run", ["--user", "/bin/true"]),
  systemctl: attempt("/usr/bin/systemctl", ["--user", "status"]),
  prlimit: attempt("/usr/bin/prlimit", ["--", "/bin/sh", "-c", "exit 7"]),
  env: attempt("/usr/bin/env", ["/bin/sh", "-c", "exit 7"]),
  timeout: attempt("/usr/bin/timeout", ["5", "/bin/sh", "-c", "exit 7"]),
  gitLauncher: attempt(git, ["is-bare", "/tmp"]),
  systemdLauncher: attempt(systemd, ["manager-version"]),
  probeLauncher: attempt(probe, [crypto.randomUUID()]),
  brokerShell: await ask(socket, JSON.stringify({ launcher: "sh", args: [] })),
  brokerSystemdLink: await ask(socket, JSON.stringify({ launcher: "draft-systemd", args: ["link", "/tmp/x.service"] })),
}));
`;

Deno.test("inside the API exec boundary git, systemd, wrappers, shells and unlisted binaries are refused, and only the broker reaches a launcher", async () => {
  const script = await readFile(RUN_MAIN, "utf8");
  const { apiExecs } = runMainBoundary(script);
  const broker = await startBroker();
  const scratch = await makeTempDir({ prefix: "bakery-run-grant-" });
  try {
    const probe = `${scratch}/probe.mjs`;
    await writeFile(probe, PROBE);
    const node = realpathSync(nodeBinary());
    const launcher = (name: string) => `${root}/infra/server-exec/${name}.mjs`;
    const child = spawn(EXEC_BOUNDARY, [
      "--proc",
      ...[node, ...apiExecs].flatMap((path) => ["--exec", path]),
      "--ro",
      root,
      "--rw",
      scratch,
      "--rw",
      broker.socket,
      "--env",
      "PATH",
      "--",
      node,
      probe,
      launcher("git"),
      launcher("draft-systemd"),
      launcher("artifact-probe"),
      `${root}/node_modules/.bin/deno`,
      broker.socket,
    ], {
      env: { ...process.env, PATH: `${dirname(node)}:/usr/bin:/bin` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [[status], text, errors] = await Promise.all([
      once(child, "close"),
      readText(child.stdout),
      readText(child.stderr),
    ]);
    assertEquals(status, 0, errors);
    assertEquals(JSON.parse(text.trim().split("\n").at(-1)!), {
      sh: "denied",
      bash: "denied",
      deno: "denied",
      python: "denied",
      unlisted: "denied",
      git: "denied",
      systemdRun: "denied",
      systemctl: "denied",
      prlimit: "denied",
      env: "denied",
      timeout: "denied",
      gitLauncher: "denied",
      systemdLauncher: "denied",
      probeLauncher: "denied",
      brokerShell: "BROKER_LAUNCHER_UNKNOWN",
      brokerSystemdLink: "BROKER_ARGUMENTS_INVALID",
    });
  } finally {
    await rm(scratch, { recursive: true });
    await broker.stop();
  }
});

Deno.test("a draft runs through the systemd launcher, and a host without systemd reports isolation unavailable", async () => {
  const candidate = await initializeUnderNode(
    { launcher: "systemd" },
    "through the launcher",
  );
  assertEquals(candidate, { text: "through the launcher" });

  const directory = await makeTempDir({ prefix: "bakery-no-systemd-" });
  try {
    const copy = `${directory}/draft-systemd.mjs`;
    const script = (await readFile(SERVER_DRAFT_SYSTEMD_LAUNCHER, "utf8"))
      .replaceAll("/usr/bin/systemd-run", "/nonexistent/systemd-run");
    await writeFile(copy, script);
    await chmod(copy, 0o700);
    const { error } = await initializeUnderNode(
      { launcher: "systemd", systemdLauncherPath: copy },
      "x",
    );
    assertEquals(error?.name, "DraftIsolationError", JSON.stringify(error));
    assertEquals(error?.kind, "unavailable");
    assertEquals(error?.message, "HOST_ISOLATION_UNAVAILABLE");
  } finally {
    await rm(directory, { recursive: true });
  }
});

Deno.test("on a host without systemd, bad input is still 64 and only valid calls are 69", async () => {
  const directory = await makeTempDir({ prefix: "bakery-no-systemd-" });
  try {
    const copy = `${directory}/draft-systemd.mjs`;
    await writeFile(
      copy,
      (await readFile(SERVER_DRAFT_SYSTEMD_LAUNCHER, "utf8")).replaceAll(
        "/usr/bin/systemd-run",
        "/nonexistent/systemd-run",
      ),
    );
    await chmod(copy, 0o700);
    const code = (args: string[]) =>
      spawnSync(copy, args, { env: {}, stdio: "ignore" }).status;
    assertEquals(code(["link", "/tmp/x.service"]), 64);
    assertEquals(code(["run", "not-a-uuid", "1"]), 64);
    assertEquals(code(["stop", crypto.randomUUID()]), 69);
    assertEquals(code(["run", crypto.randomUUID(), "1"]), 69);
  } finally {
    await rm(directory, { recursive: true });
  }
});

Deno.test("dispatch.sh takes no arguments and the systemd launcher only runs under Node", () => {
  const dispatch = SERVER_DRAFT_SYSTEMD_LAUNCHER.replace(
    "draft-systemd.sh",
    "dispatch.sh",
  );
  for (const args of [["x"], ["eval", "Deno.exit(7)"], ["--allow-all"]]) {
    const { status } = spawnSync(dispatch, args, { env: {}, stdio: "ignore" });
    assertEquals(status, 64, JSON.stringify(args));
  }
  const { status } = spawnSync("/bin/sh", [
    "-c",
    `'${SERVER_DRAFT_SYSTEMD_LAUNCHER}' run ${crypto.randomUUID()} 1; exit $?`,
  ], { env: {}, stdio: "ignore" });
  assertEquals(status, 70);
});

Deno.test("the server hands the launcher the per-isolation backstop as its run operand", async () => {
  // The slow-start tests use the raw systemd-run path (they inject a worker);
  // production goes through the launcher, whose own 1-30 check cannot tell 7
  // from 1. A recording stub shows exactly what the server passes.
  const directory = await makeTempDir({ prefix: "bakery-operand-" });
  try {
    const log = `${directory}/calls`;
    const stub = `${directory}/draft-systemd.sh`;
    await writeFile(
      stub,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexit 69\n`,
    );
    await chmod(stub, 0o700);
    await createDraftIsolation({
      launcher: "systemd",
      systemdLauncherPath: stub,
    })
      .initialize("x").catch(() => undefined);
    const runs = (await readFile(log, "utf8")).split("\n").filter((line) =>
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
    await rm(directory, { recursive: true });
  }
});
