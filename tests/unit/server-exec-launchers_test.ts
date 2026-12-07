import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  SYSTEMD_UNIT_PROPERTIES,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import {
  SERVER_DISPATCH_LAUNCHER,
  SERVER_DRAFT_SYSTEMD_LAUNCHER,
  SERVER_GIT_LAUNCHER,
  systemdLauncherArgs,
  UnsupportedSystemdInvocationError,
} from "../../apps/server/src/platform/server-exec.ts";

const uuid = "0f1e2d3c-4b5a-4968-8776-655443322110";
const unit = `bakery-draft-${uuid}.service`;

function commandsOf(script: string): string {
  return script.split("\n").filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

const draftLauncher = await import(
  new URL("../../infra/server-exec/draft-systemd.mjs", import.meta.url).href
);
const gitLauncher = await import(
  new URL("../../infra/server-exec/git.mjs", import.meta.url).href
);
const oid = "a".repeat(40);

type DraftHost = Record<string, (...args: string[]) => unknown>;

function draftHost(overrides: DraftHost = {}): DraftHost {
  return {
    uid: () => 1000,
    executable: () => true,
    parentExecutable: () => "/opt/node/bin/node",
    repositoryRoot: () => "/repo",
    isFile: () => true,
    realDirectory: (path: string) => `${path}.real`,
    ...overrides,
  };
}

function runPlan(overrides: DraftHost = {}) {
  return draftLauncher.draftSystemdPlan(
    ["run", uuid, "7"],
    draftHost(overrides),
  );
}

Deno.test("the systemd draft launcher pins the server's unit properties", async () => {
  const plan = runPlan();
  assertEquals(plan.command, "/usr/bin/systemd-run");
  const properties = plan.args.filter((arg: string) =>
    arg.startsWith("--property=")
  );
  for (const property of SYSTEMD_UNIT_PROPERTIES) {
    assert(properties.includes(property), property);
  }
  assert(properties.includes("--property=RuntimeMaxSec=7s"));
  assertEquals(
    properties.length,
    SYSTEMD_UNIT_PROPERTIES.length + 1,
    "the launcher sets a property the server does not",
  );
  assertEquals(
    SYSTEMD_UNIT_PROPERTIES.some((property) =>
      property.startsWith("--property=RuntimeMaxSec=")
    ),
    false,
  );
  const knowledge = "/repo/apps/server/src/modules/knowledge";
  const worker = `${knowledge}/draft-import-worker.ts`;
  const loroLink = "/repo/apps/server/node_modules/loro-crdt";
  const boundaryAt = plan.args.indexOf("/repo/infra/exec-boundary/launch.sh");
  assertEquals(plan.args.slice(boundaryAt, boundaryAt + 5), [
    "/repo/infra/exec-boundary/launch.sh",
    "--ro-root",
    "--hostname",
    "bakery-draft-worker",
    "--",
  ]);
  assertEquals(plan.args.indexOf("/opt/node/bin/node"), boundaryAt + 5);
  assertEquals(plan.args.slice(plan.args.indexOf("/opt/node/bin/node")), [
    "/opt/node/bin/node",
    "--permission",
    `--allow-fs-read=${worker}`,
    `--allow-fs-read=${knowledge}/drafts.ts`,
    `--allow-fs-read=${loroLink}`,
    `--allow-fs-read=${loroLink}.real`,
    worker,
  ]);
  assertEquals(plan.env, {
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    LC_ALL: "C",
  });
  for (const operation of ["kill", "stop", "reset-failed", "journal"]) {
    const other = draftLauncher.draftSystemdPlan(
      [operation, uuid],
      draftHost(),
    );
    assert(
      !other.args.some((arg: string) => arg.startsWith("--property=Memory")),
      operation,
    );
  }
  const source = await Deno.readTextFile(SERVER_DRAFT_SYSTEMD_LAUNCHER);
  assert(
    !/--allow-(?!fs-read=)|eval|shell\s*:|execSync|execFile/.test(source),
    "a permission beyond reading the worker's files, an eval or a shell",
  );
  assertEquals(source.match(/\bspawn\(/g)?.length, 1);
  for (const path of [SERVER_DRAFT_SYSTEMD_LAUNCHER, SERVER_GIT_LAUNCHER]) {
    assert(((await Deno.stat(path)).mode! & 0o111) !== 0, path);
  }
});

Deno.test("the systemd draft launcher runs the worker only under a Node parent, with systemd and the worker present", () => {
  assertEquals(runPlan({ executable: () => false }), { exit: 69 });
  assertEquals(
    draftLauncher.draftSystemdPlan(
      ["stop", uuid],
      draftHost({ executable: () => false }),
    ),
    { exit: 69 },
  );
  assertEquals(
    draftLauncher.draftSystemdPlan(
      ["stop", "x"],
      draftHost({ executable: () => false }),
    ),
    { exit: 64 },
  );
  assertEquals(
    runPlan({
      executable: (path: string) => !path.endsWith("/exec-boundary/launch.sh"),
    }),
    { exit: 70 },
  );
  assertEquals(runPlan({ parentExecutable: () => "/usr/bin/deno" }), {
    exit: 70,
  });
  assertEquals(runPlan({ parentExecutable: () => "node" }), { exit: 70 });
  assertEquals(
    runPlan({ parentExecutable: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(
    runPlan({ repositoryRoot: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(runPlan({ isFile: () => false }), { exit: 70 });
  assertEquals(
    runPlan({ realDirectory: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(runPlan({ uid: () => "x" }), { exit: 70 });
});

Deno.test("the git launcher bounds every local read with a 256 MiB address-space limit", () => {
  const local = [
    ["cat-file-type", "/r.git", oid],
    ["cat-file-size", "/r.git", oid],
    ["cat-file", "/r.git", "blob", oid],
    ["is-bare", "/r.git"],
    ["is-shallow", "/r.git"],
    ["verify-commit", "/r.git", "FETCH_HEAD"],
    ["hash-object", "/r.git", "blob"],
    ["init-bare", "/r.git"],
    ["ls-tree", "/r.git"],
    ["ls-tree", "/r.git", "a/b"],
  ];
  for (const argv of local) {
    const plan = gitLauncher.gitPlan(argv);
    assertEquals(plan.command, "/usr/bin/prlimit", argv.join(" "));
    assertEquals(plan.args.slice(0, 3), [
      "--as=268435456:268435456",
      "--",
      "/usr/bin/git",
    ], "local_git lost its address-space limit");
    assertEquals(
      plan.args.filter((arg: string) => arg === "/usr/bin/git").length,
      1,
    );
    assertEquals(plan.env, gitLauncher.environment(""));
  }
  const remote = gitLauncher.gitPlan([
    "fetch",
    "/r.git",
    "https://example.test/r.git",
    "example.test:443:192.0.2.1",
    "main",
  ]);
  assertEquals(remote.command, "/usr/bin/timeout");
  assertEquals(remote.args.slice(0, 6), [
    "--kill-after=5",
    "120",
    "/usr/bin/prlimit",
    "--fsize=unlimited:unlimited",
    "--",
    "/usr/bin/git",
  ]);
});

Deno.test("every systemctl and journalctl call maps onto a launcher operation", () => {
  const cases: [string[], string[]][] = [
    [["--user", "show", "--property=Version", "--value"], ["manager-version"]],
    [["--user", "kill", "--kill-who=all", "--signal=KILL", unit], [
      "kill",
      uuid,
    ]],
    [["--user", "stop", unit], ["stop", uuid]],
    [["--user", "reset-failed", unit], ["reset-failed", uuid]],
    [[
      "--user",
      "show",
      unit,
      "--property=LoadState",
      "--property=ActiveState",
      "--property=ControlGroup",
      "--property=MainPID",
    ], ["show-boundary", uuid]],
    [["--user", "show", unit, "--property=PrivateUsers", "--value"], [
      "show-private-users",
      uuid,
    ]],
    [[
      "--user",
      "status",
      unit,
      "--no-pager",
      "--lines=8",
      "--output=short",
      "--full",
    ], ["status", uuid]],
    [[
      "--user",
      "--unit",
      unit,
      "--no-pager",
      "--lines",
      "20",
      "--output=cat",
    ], ["journal", uuid]],
  ];
  for (const [args, expected] of cases) {
    assertEquals(systemdLauncherArgs(args), expected, args.join(" "));
  }
  for (
    const args of [
      ["--user", "stop", "other.service"],
      ["--user", "stop", `bakery-draft-${uuid.toUpperCase()}.service`],
      ["--user", "link", "/tmp/evil.service"],
      ["--user", "start", unit],
      ["--user", "edit", unit],
      ["--user", "kill", "--signal=KILL", unit],
      ["--user", "show", unit],
    ]
  ) {
    assertThrows(
      () => systemdLauncherArgs(args),
      UnsupportedSystemdInvocationError,
      undefined,
      args.join(" "),
    );
  }
});

Deno.test("the systemd draft launcher refuses everything it does not define", async () => {
  for (
    const args of [
      [],
      ["link", "/tmp/x.service"],
      ["run"],
      ["run", uuid],
      ["run", uuid, "0"],
      ["run", uuid, "31"],
      ["run", uuid, "1", "extra"],
      ["run", "not-a-uuid", "1"],
      ["stop", uuid.toUpperCase()],
      ["stop", uuid, "extra"],
      ["journal", "../x"],
      ["manager-version", "extra"],
      ["exec", "/bin/sh"],
    ]
  ) {
    const { code } = await new Deno.Command(SERVER_DRAFT_SYSTEMD_LAUNCHER, {
      args,
      clearEnv: true,
      env: { PATH: Deno.env.get("PATH") ?? "" },
      stdout: "null",
      stderr: "null",
    }).output();
    assertEquals(code, 64, JSON.stringify(args));
  }
});

Deno.test("the connected snapshot fetch leaves out large blobs and caps what it writes", () => {
  assertEquals(gitLauncher.SNAPSHOT_BLOB_BYTES, 1048577);
  const plan = gitLauncher.gitPlan([
    "fetch-snapshot",
    "/r.git",
    "https://example.test/r.git",
    "example.test:443:192.0.2.1",
    "refs/heads/main",
  ]);
  assert(
    plan.args.includes("--filter=blob:limit=1048577"),
    "the snapshot fetch downloads every blob",
  );
  assert(
    plan.args.includes("--fsize=268435456:268435456"),
    "the snapshot fetch has no size cap",
  );
  assert(
    plan.args.indexOf("--fsize=268435456:268435456") <
      plan.args.indexOf("/usr/bin/git"),
    "the cap must wrap git",
  );
});

Deno.test("the dispatch launcher runs its parent Node on the fixed dispatch module and reads only the repository", async () => {
  const commands = commandsOf(
    await Deno.readTextFile(SERVER_DISPATCH_LAUNCHER),
  );
  assert(commands.includes('case "$node" in /*/node) ;; *) exit 70 ;; esac'));
  assert(
    commands.includes(
      'exec "$node" --permission "--allow-fs-read=$root" \\\n' +
        '  --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$module"',
    ),
  );
  assert(
    !/--allow-(?!fs-read=)|eval|\$[@*1-9]|deno/.test(commands),
    "a permission beyond reading the repository, an eval, an argument or Deno",
  );
});

Deno.test("the dispatch launcher refuses arguments and any parent but Node", async () => {
  for (const args of [["x"], ["eval", "1"], ["--allow-all"]]) {
    const { code } = await new Deno.Command(SERVER_DISPATCH_LAUNCHER, {
      args,
      clearEnv: true,
      stdout: "null",
      stderr: "null",
    }).output();
    assertEquals(code, 64, JSON.stringify(args));
  }
  const { code } = await new Deno.Command("/usr/bin/setsid", {
    args: ["--fork", "--wait", SERVER_DISPATCH_LAUNCHER],
    clearEnv: true,
    stdout: "null",
    stderr: "null",
  }).output();
  assertEquals(code, 70);
});
