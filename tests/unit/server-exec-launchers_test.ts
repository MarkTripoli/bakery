import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  SYSTEMD_UNIT_PROPERTIES,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import {
  gitLauncherArgs,
  SERVER_DISPATCH_LAUNCHER,
  SERVER_DRAFT_SYSTEMD_LAUNCHER,
  runBranchLauncherArgs,
  SERVER_GIT_LAUNCHER,
  systemdLauncherArgs,
  UnsupportedSystemdInvocationError,
} from "../../apps/server/src/platform/server-exec.ts";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";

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
const broker = await import(
  new URL("../../infra/server-exec/broker.mjs", import.meta.url).href
);
const pushUrl = "https://github.com/o/r.git";
const pushRepository = "/tmp/bakery-push-a1/repository.git";
const pushPin = "github.com:443:140.82.112.3";
const pushToken = "ghs_pushTokenThatMustNeverLeak0123456789";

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

test("the systemd draft launcher pins the server's unit properties", async () => {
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
  const source = await readFile(SERVER_DRAFT_SYSTEMD_LAUNCHER, "utf8");
  assert(
    !/--allow-(?!fs-read=)|eval|shell\s*:|execSync|execFile/.test(source),
    "a permission beyond reading the worker's files, an eval or a shell",
  );
  assertEquals(source.match(/\bspawn\(/g)?.length, 1);
  for (const path of [SERVER_DRAFT_SYSTEMD_LAUNCHER, SERVER_GIT_LAUNCHER]) {
    assert(((await stat(path)).mode & 0o111) !== 0, path);
  }
});

test("the systemd draft launcher runs the worker only under a Node parent, with systemd and the worker present", () => {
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

test("the git launcher bounds every local read with a 256 MiB address-space limit", () => {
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

test("every systemctl and journalctl call maps onto a launcher operation", () => {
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

test("the systemd draft launcher refuses everything it does not define", () => {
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
    const { status } = spawnSync(SERVER_DRAFT_SYSTEMD_LAUNCHER, args, {
      env: { PATH: process.env.PATH ?? "" },
      stdio: "ignore",
    });
    assertEquals(status, 64, JSON.stringify(args));
  }
});

test("the connected snapshot fetch leaves out large blobs and caps what it writes", () => {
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

test("the dispatch launcher runs its parent Node on the fixed dispatch module and reads only the repository", async () => {
  const commands = commandsOf(
    await readFile(SERVER_DISPATCH_LAUNCHER, "utf8"),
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

test("the dispatch launcher refuses arguments and any parent but Node", () => {
  for (const args of [["x"], ["eval", "1"], ["--allow-all"]]) {
    const { status } = spawnSync(SERVER_DISPATCH_LAUNCHER, args, {
      env: {},
      stdio: "ignore",
    });
    assertEquals(status, 64, JSON.stringify(args));
  }
  const { status } = spawnSync("/usr/bin/setsid", [
    "--fork",
    "--wait",
    SERVER_DISPATCH_LAUNCHER,
  ], {
    env: {},
    stdio: "ignore",
  });
  assertEquals(status, 70);
});

test("the run branch push maps onto fixed launcher operations", () => {
  const cases: [Parameters<typeof runBranchLauncherArgs>[1], string[]][] = [
    [{ kind: "bundle-heads" }, ["bundle-heads", "/r.git"]],
    [{ kind: "fetch-bundle" }, ["fetch-bundle", "/r.git"]],
    [
      {
        kind: "ls-remote-auth",
        url: pushUrl,
        pin: pushPin,
        ref: "refs/heads/bakery/run-1",
      },
      ["ls-remote-auth", "/r.git", pushUrl, pushPin, "refs/heads/bakery/run-1"],
    ],
    [{ kind: "fetch-auth", url: pushUrl, pin: pushPin, sha: oid }, [
      "fetch-auth",
      "/r.git",
      pushUrl,
      pushPin,
      oid,
    ]],
    [
      {
        kind: "push-auth",
        url: pushUrl,
        pin: pushPin,
        sha: oid,
        branch: "bakery/run-1",
      },
      ["push-auth", pushRepository, pushUrl, pushPin, oid, "bakery/run-1"],
    ],
  ];
  for (const [operation, argv] of cases) {
    const mapped = runBranchLauncherArgs(argv[1]!, operation);
    assertEquals(mapped, argv);
    assert(broker.argumentsAllowed("git", mapped), mapped.join(" "));
    assert(!("refused" in gitLauncher.gitPlan(mapped)), mapped.join(" "));
  }
});

test("the bundle operations read only run.bundle inside the git directory", () => {
  const heads = gitLauncher.gitPlan(["bundle-heads", "/r.git"]);
  assertEquals(heads.args.slice(-3), [
    "bundle",
    "list-heads",
    "/r.git/run.bundle",
  ]);
  assertEquals(heads.env, gitLauncher.environment(""));
  const fetched = gitLauncher.gitPlan(["fetch-bundle", "/r.git"]);
  assertEquals(fetched.command, "/usr/bin/prlimit");
  assert(fetched.args.includes("protocol.allow=never"));
  assert(fetched.args.includes("maintenance.auto=false"));
  assert(fetched.args.includes("gc.auto=0"));
  assertEquals(fetched.args.slice(-2), [
    "/r.git/run.bundle",
    "+refs/bakery/candidate:refs/bakery/candidate",
  ]);
  assertEquals(fetched.env, gitLauncher.environment("file"));
  const verified = gitLauncher.gitPlan([
    "verify-commit",
    "/r.git",
    "refs/bakery/candidate",
  ]);
  assertEquals(verified.args.at(-1), "refs/bakery/candidate^{commit}");
});

test("the base bundle operations fetch one commit and bundle it under a file size bound", () => {
  const fetchArgs = [
    "-c",
    "credential.helper=",
    "-c",
    "core.askPass=",
    "-c",
    "http.followRedirects=false",
    "-c",
    "protocol.version=2",
    "-c",
    `http.curloptResolve=${pushPin}`,
    "fetch",
    "--no-tags",
    "--depth=1",
    "--",
    pushUrl,
    oid,
  ];
  const fetchMapped = gitLauncherArgs("/r.git", fetchArgs);
  assertEquals(fetchMapped, ["fetch-base", "/r.git", pushUrl, pushPin, oid]);
  const bundleMapped = gitLauncherArgs("/r.git", [
    "bundle",
    "create",
    "--quiet",
    "base.bundle",
    "FETCH_HEAD",
  ]);
  assertEquals(bundleMapped, ["bundle-base", "/r.git"]);
  const bound =
    `--fsize=${gitLauncher.BASE_BUNDLE_BYTES}:${gitLauncher.BASE_BUNDLE_BYTES}`;
  for (const mapped of [fetchMapped, bundleMapped]) {
    assert(broker.argumentsAllowed("git", mapped), mapped.join(" "));
    const plan = gitLauncher.gitPlan(mapped);
    assert(plan.args.includes(bound), mapped.join(" "));
  }
  assertEquals(gitLauncher.gitPlan(fetchMapped).token, gitLauncher.READ_HEADER);
  assert(!("token" in gitLauncher.gitPlan(bundleMapped)));
  const ready = gitLauncher.withToken(
    gitLauncher.gitPlan(fetchMapped),
    "ghs_readToken\n",
  );
  assertEquals(ready.env.GIT_CONFIG_COUNT, "1");
  assertEquals(ready.env.GIT_CONFIG_KEY_0, "http.extraHeader");
  assertEquals(
    ready.env.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${btoa("x-access-token:ghs_readToken")}`,
  );
  assert(!ready.args.some((arg: string) => arg.includes("ghs_readToken")));
  assert(!ready.args.some((arg: string) => /extraheader/i.test(arg)));
  assertEquals(ready.env[gitLauncher.PUSH_TOKEN_VARIABLE], undefined);
  const fetched = gitLauncher.gitPlan(fetchMapped);
  assertEquals(fetched.args.slice(-6), [
    "fetch",
    "--no-tags",
    "--depth=1",
    "--",
    pushUrl,
    oid,
  ]);
  const bundled = gitLauncher.gitPlan(bundleMapped);
  assertEquals(bundled.args.slice(-5), [
    "bundle",
    "create",
    "--quiet",
    "/r.git/base.bundle",
    "FETCH_HEAD",
  ]);
  assertEquals(bundled.env, gitLauncher.environment(""));
  for (
    const argv of [
      ["fetch-base", "/r.git", pushUrl, pushPin, "main"],
      ["fetch-base", "/r.git", pushUrl, pushPin, "a".repeat(39)],
      ["fetch-base", "/r.git", "file:///r.git", pushPin, oid],
      ["fetch-base", "/r.git", pushUrl, "evil.test:443:1.2.3.4", oid],
      ["bundle-base", "/r.git", "HEAD"],
    ]
  ) {
    assertEquals(gitLauncher.gitPlan(argv), { refused: 64 }, argv.join(" "));
  }
  assert(
    !broker.argumentsAllowed("git", [
      "fetch-base",
      "/r.git",
      pushUrl,
      pushPin,
      "main",
    ]),
  );
  assert(!broker.argumentsAllowed("git", ["bundle-base", "/r.git", "HEAD"]));
});

test("the authenticated operations take the token from stdin, never argv", () => {
  const plans = [
    ["ls-remote-auth", "/r.git", pushUrl, pushPin, "refs/heads/bakery/run-1"],
    ["fetch-auth", "/r.git", pushUrl, pushPin, oid],
    ["push-auth", pushRepository, pushUrl, pushPin, oid, "bakery/run-1"],
  ].map((argv) => gitLauncher.gitPlan(argv));
  for (const plan of plans) {
    assertEquals(plan.command, "/usr/bin/timeout");
    assertEquals(plan.token, gitLauncher.PUSH_TOKEN_VARIABLE);
    assertEquals(plan.env.GIT_ALLOW_PROTOCOL, "https");
    assert(plan.args.includes(`http.curloptResolve=${pushPin}`));
    assert(plan.args.includes("core.askPass="));
    const resets = plan.args.indexOf("credential.helper=");
    const helper = plan.args.findIndex((arg: string) =>
      arg.startsWith("credential.helper=!")
    );
    assert(resets !== -1 && helper > resets);
    assert(plan.args[helper].includes(`$${gitLauncher.PUSH_TOKEN_VARIABLE}`));
    const ready = gitLauncher.withToken(plan, `${pushToken}\n`);
    assertEquals(ready.env[gitLauncher.PUSH_TOKEN_VARIABLE], pushToken);
    assert(!("token" in ready));
    assert(!ready.args.some((arg: string) => arg.includes(pushToken)));
  }
  const plan = plans[0];
  for (
    const bad of ["", "\n", "a b", "a\nb", "a\tb", "x".repeat(1026), "a\x7f"]
  ) {
    assertEquals(gitLauncher.withToken(plan, bad), { refused: 64 }, bad);
  }
  assertEquals(plans[2].args.slice(-2), [
    pushUrl,
    `${oid}:refs/heads/bakery/run-1`,
  ]);
});

test("the git launcher and broker refuse malformed push operations", () => {
  const refused = [
    ["bundle-heads", "/r.git", "extra"],
    ["fetch-bundle", "/r.git", "refs/bakery/candidate"],
    ["fetch-bundle", "/r.git", "refs/bakery/rescued/1"],
    ["verify-commit", "/r.git", "refs/heads/main"],
    ["ls-remote-auth", "/r.git", pushUrl, pushPin, "refs/tags/v1"],
    ["ls-remote-auth", "/r.git", pushUrl, pushPin, "refs/heads/a", "x"],
    [
      "ls-remote-auth",
      "/r.git",
      pushUrl,
      "evil.test:443:1.2.3.4",
      "refs/heads/a",
    ],
    ["fetch-auth", "/r.git", pushUrl, pushPin, "main"],
    ["fetch-auth", "/r.git", pushUrl, pushPin, "a".repeat(39)],
    ["fetch-auth", "/r.git", pushUrl, pushPin, "A".repeat(40)],
    ["fetch-auth", "/r.git", "http://github.com/o/r.git", pushPin, oid],
    ["fetch-auth", "/r.git", "file:///r.git", pushPin, oid],
    ["push-auth", pushRepository, pushUrl, pushPin, oid],
    ["push-auth", pushRepository, pushUrl, pushPin, oid, "-f"],
    ["push-auth", pushRepository, pushUrl, pushPin, oid, "a:b"],
    ["push-auth", pushRepository, pushUrl, pushPin, oid, "a/../b"],
    ["push-auth", pushRepository, pushUrl, pushPin, oid, "main", pushToken],
    ["push-auth", pushRepository, pushUrl, pushPin, "x", "main"],
    ["push-auth", pushRepository, pushUrl, "", oid, "main"],
  ];
  for (const argv of refused) {
    assertEquals(gitLauncher.gitPlan(argv), { refused: 64 }, argv.join(" "));
  }
  for (
    const argv of [
      ["bundle-heads", "/r.git", "extra"],
      ["fetch-bundle", "/r.git", "refs/bakery/candidate"],
      ["verify-commit", "/r.git", "refs/heads/main"],
      ["ls-remote-auth", "/r.git", pushUrl, pushPin, "refs/tags/v1"],
      ["fetch-auth", "/r.git", pushUrl, pushPin, "main"],
      ["push-auth", pushRepository, pushUrl, pushPin, oid, "-f"],
      ["push-auth", pushRepository, pushUrl, pushPin, oid, "main", pushToken],
      ["push-auth", pushRepository, pushUrl, "", oid, "main"],
    ]
  ) {
    assert(!broker.argumentsAllowed("git", argv), argv.join(" "));
  }
});

async function looseObjectRepository(): Promise<
  { root: string; gitDir: string }
> {
  const root = await mkdtemp(join(tmpdir(), "base-bundle-threads-"));
  const git = (...args: string[]) => {
    const ran = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (ran.status !== 0) {
      throw new Error(`git ${args[0]} failed: ${ran.stderr}`);
    }
    return ran.stdout.trim();
  };
  git("init", "--quiet");
  for (let file = 0; file < 400; file++) {
    const bytes = new Uint8Array(1500);
    crypto.getRandomValues(bytes);
    await writeFile(
      join(root, `f${file}`),
      Buffer.from(bytes).toString("base64"),
    );
  }
  git("add", ".");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@bakery.local",
    "commit",
    "--quiet",
    "-m",
    "base",
  );
  const gitDir = join(root, ".git");
  await writeFile(join(gitDir, "FETCH_HEAD"), `${git("rev-parse", "HEAD")}\n`);
  return { root, gitDir };
}

function runUnderLargeThreadStacks(
  plan: { command: string; args: string[]; env: Record<string, string> },
) {
  return spawnSync("/usr/bin/prlimit", [
    "--stack=134217728",
    "--",
    plan.command,
    ...plan.args,
  ], { env: plan.env, encoding: "utf8" });
}

test("the base bundle is packed on one thread, so it fits the local address-space limit", async () => {
  const { root, gitDir } = await looseObjectRepository();
  try {
    const plan = gitLauncher.gitPlan(["bundle-base", gitDir]);
    const threads = plan.args.indexOf("pack.threads=1");
    assert(threads > 0 && plan.args[threads - 1] === "-c");
    assert(threads < plan.args.indexOf("bundle"));
    const bundled = runUnderLargeThreadStacks(plan);
    assertEquals(bundled.status, 0, bundled.stderr);
    assert((await stat(join(gitDir, "base.bundle"))).size > 0);
    if (availableParallelism() > 1) {
      await rm(join(gitDir, "base.bundle"));
      const unbounded = runUnderLargeThreadStacks({
        ...plan,
        args: plan.args.filter((arg: string, index: number) =>
          arg !== "pack.threads=1" && plan.args[index + 1] !== "pack.threads=1"
        ),
      });
      assertEquals(unbounded.status, 1);
      assert(unbounded.stderr.includes("unable to create thread"));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every local git plan caps pack threads", () => {
  for (
    const argv of [
      ["bundle-base", "/r.git"],
      ["bundle-heads", "/r.git"],
      ["init-bare", "/r.git"],
      ["verify-commit", "/r.git", "FETCH_HEAD"],
    ]
  ) {
    const plan = gitLauncher.gitPlan(argv);
    assertEquals(plan.command, "/usr/bin/prlimit", argv.join(" "));
    assert(plan.args.includes("pack.threads=1"), argv.join(" "));
  }
});
