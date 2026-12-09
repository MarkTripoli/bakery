import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { test } from "node:test";

const source = new URL("../../infra/exec-boundary/launch.sh", import.meta.url)
  .pathname;
const CAT = "/usr/bin/cat";
const SH = "/usr/bin/sh";
const ENV = "/usr/bin/env";

type Result = { code: number | null; out: string; err: string };

function scratch(): string {
  return mkdtempSync("/var/tmp/bakery-exec-boundary-");
}

function launcherCopy(directory: string, replacements: Record<string, string>) {
  let text = readFileSync(source, "utf8");
  for (const [name, value] of Object.entries(replacements)) {
    const pattern = new RegExp(`^${name}=.*$`, "m");
    assert(pattern.test(text), name);
    text = text.replace(pattern, () => `${name}=${value}`);
  }
  const path = join(directory, "launch.sh");
  writeFileSync(path, text);
  chmodSync(path, 0o700);
  return path;
}

function launch(
  args: string[],
  options: { script?: string; env?: Record<string, string> } = {},
): Result {
  const run = spawnSync(options.script ?? source, args, {
    env: options.env ?? {},
    encoding: "utf8",
  });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

test("a call with no command, a relative path or a bad name is a usage error", () => {
  assertEquals(launch([]).code, 64);
  assertEquals(launch(["--exec", CAT, "--", "cat"]).code, 64);
  assertEquals(launch(["--exec", "cat", "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT, "--env", "1BAD", "--", CAT]).code, 64);
  assertEquals(launch(["--ro-root", "--exec", CAT, "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT, "--hide", "/home", "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT]).code, 64);
});

test("an allowlisted binary runs and an unlisted one, a shell included, is refused", () => {
  const listed = launch(["--exec", CAT, "--", CAT, "--version"]);
  assertEquals(listed.code, 0, listed.err);
  const shell = launch(["--exec", CAT, "--", SH, "-c", "exit 7"]);
  assertEquals(shell.code, 1);
  assertStringIncludes(shell.err, "execvp");
  const viaListedEnv = launch(["--exec", ENV, "--", ENV, SH, "-c", "exit 7"]);
  assert(viaListedEnv.code !== 7, JSON.stringify(viaListedEnv));
  assertEquals(viaListedEnv.code, 127);
});

test("only listed binaries are visible in the closed mode", () => {
  const directory = scratch();
  try {
    const seen = launch([
      "--exec",
      CAT,
      "--exec",
      ENV,
      "--",
      ENV,
      CAT,
      "--version",
    ]);
    assertEquals(seen.code, 0, seen.err);
    const bash = launch(["--exec", CAT, "--", CAT, "/usr/bin/bash"]);
    assertEquals(bash.code, 1);
    assertStringIncludes(bash.err, "No such file");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("only the named environment variables reach the command", () => {
  const run = launch(
    ["--exec", ENV, "--env", "KEEP", "--", ENV],
    { env: { KEEP: "1", DROP: "2", SECRET_TOKEN: "3" } },
  );
  assertEquals(run.code, 0, run.err);
  const names = run.out.split("\n").filter((line) => line !== "").map((line) =>
    line.split("=")[0]
  );
  assert(names.includes("KEEP"));
  for (const name of ["DROP", "SECRET_TOKEN"]) {
    assert(!names.includes(name), name);
  }
});

test("with no bwrap the launcher refuses with 70 and the command never runs", () => {
  const directory = scratch();
  try {
    const marker = join(directory, "ran");
    const script = launcherCopy(directory, { BWRAP: "/nonexistent/bwrap" });
    const run = launch(
      ["--ro-root", "--rw", directory, "--", SH, "-c", `: > ${marker}`],
      { script },
    );
    assertEquals(run.code, 70);
    assertStringIncludes(run.err, "EXEC_BOUNDARY_UNAVAILABLE");
    assertEquals(existsSync(marker), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a bwrap that fails its trial run is refused with 70 before the command runs", () => {
  const directory = scratch();
  try {
    const marker = join(directory, "ran");
    const script = launcherCopy(directory, { BWRAP: "/usr/bin/false" });
    for (
      const args of [
        ["--ro-root", "--rw", directory, "--", SH, "-c", `: > ${marker}`],
        ["--exec", SH, "--", SH, "-c", `: > ${marker}`],
      ]
    ) {
      const run = launch(args, { script });
      assertEquals(run.code, 70, run.err);
      assertStringIncludes(run.err, "trial run failed");
    }
    assertEquals(existsSync(marker), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a failed trial run names the host restriction only when a bare user namespace fails too", () => {
  const directory = scratch();
  try {
    const restriction = join(directory, "restriction");
    writeFileSync(restriction, "1\n");
    const run = (name: string, body: string) => {
      const fake = join(directory, name);
      writeFileSync(fake, `#!/bin/sh\n${body}\n`);
      chmodSync(fake, 0o700);
      const script = launcherCopy(directory, {
        BWRAP: fake,
        RESTRICTION: restriction,
      });
      return launch(["--ro-root", "--", SH, "-c", "exit 0"], { script });
    };
    const boundaryOnly = run(
      "fails-with-the-boundary",
      `for argument in "$@"; do
  if [ "$argument" = --die-with-parent ]; then echo 'bwrap: mount refused' >&2; exit 1; fi
done`,
    );
    assertEquals(boundaryOnly.code, 70, boundaryOnly.err);
    assertEquals(
      boundaryOnly.err,
      "EXEC_BOUNDARY_UNAVAILABLE: trial run failed: bwrap: mount refused\n",
    );
    const everyNamespace = run("always-fails", "exit 1");
    assertEquals(everyNamespace.code, 70, everyNamespace.err);
    assertStringIncludes(
      everyNamespace.err,
      "this host restricts user namespaces",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a hidden path that is an absolute symlink hides what it points at", () => {
  const directory = scratch();
  try {
    const real = join(directory, "real");
    mkdirSync(real);
    writeFileSync(join(real, "secret"), "hidden");
    writeFileSync(join(directory, "file"), "hidden");
    symlinkSync(real, join(directory, "to-directory"));
    symlinkSync(join(directory, "file"), join(directory, "to-file"));
    const run = launch([
      "--ro-root",
      "--hide",
      join(directory, "to-directory"),
      "--hide",
      join(directory, "to-file"),
      "--",
      SH,
      "-c",
      `cat '${directory}/real/secret' '${directory}/to-directory/secret' '${directory}/file' '${directory}/to-file' 2>/dev/null; echo ran`,
    ]);
    assertEquals(run.code, 0, run.err);
    assertEquals(run.out, "ran\n");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a missing listed binary or path is refused with 70", () => {
  assertEquals(launch(["--exec", "/nonexistent/tool", "--", CAT]).code, 70);
  assertEquals(
    launch(["--ro-root", "--ro", "/nonexistent/dir", "--", CAT]).code,
    70,
  );
  assertEquals(
    launch(["--ro-root", "--rw", "/nonexistent/dir", "--", CAT]).code,
    70,
  );
  const missingLdd = (() => {
    const directory = scratch();
    try {
      const script = launcherCopy(directory, { LDD: "/nonexistent/ldd" });
      return launch(["--exec", CAT, "--", CAT], { script }).code;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  })();
  assertEquals(missingLdd, 70);
});

test("the read-only root refuses writes outside the rw binds and hides what it is told to", () => {
  const directory = scratch();
  try {
    const open = join(directory, "open");
    const closed = join(directory, "closed");
    const readable = join(directory, "readable");
    for (const dir of [open, closed, readable]) mkdirSync(dir);
    writeFileSync(join(closed, "secret"), "hidden");
    writeFileSync(join(readable, "note"), "visible");
    const run = (script: string) =>
      launch(
        [
          "--ro-root",
          "--hide",
          closed,
          "--ro",
          readable,
          "--rw",
          open,
          "--",
          SH,
          "-c",
          script,
        ],
      );
    const inside = run(`echo kept > '${open}/file'`);
    assertEquals(inside.code, 0, inside.err);
    assertEquals(readFileSync(join(open, "file"), "utf8"), "kept\n");
    assertEquals(run(`echo x > '${directory}/outside'`).code !== 0, true);
    assertEquals(existsSync(join(directory, "outside")), false);
    assertEquals(run(`echo x > '${readable}/other'`).code !== 0, true);
    assertEquals(run(`cat '${readable}/note'`).out, "visible");
    const hidden = run(`cat '${closed}/secret'`);
    assertEquals(hidden.code !== 0, true);
    assertEquals(hidden.out, "");
    assertEquals(run("echo x > /etc/bakery-probe").code !== 0, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--no-net leaves only loopback and --hostname sets a private hostname", () => {
  const run = launch(
    [
      "--ro-root",
      "--proc",
      "--no-net",
      "--hostname",
      "boundary-test",
      "--",
      CAT,
      "/proc/net/dev",
      "/proc/sys/kernel/hostname",
    ],
  );
  assertEquals(run.code, 0, run.err);
  const interfaces = run.out.split("\n").filter((line) =>
    line.includes(":") && !line.includes("|")
  )
    .map((line) => line.split(":")[0]!.trim());
  assertEquals(interfaces, ["lo"]);
  assertStringIncludes(run.out, "boundary-test");
});

test("--proc hides host processes, gives a fresh /proc and returns the exit status", () => {
  const listing = launch([
    "--ro-root",
    "--proc",
    "--",
    "/usr/bin/ls",
    "/proc",
  ]);
  assertEquals(listing.code, 0, listing.err);
  assertEquals(
    listing.out.split("\n").includes(String(process.pid)),
    false,
  );
  assertEquals(
    launch(["--ro-root", "--proc", "--", SH, "-c", "exit 7"]).code,
    7,
  );
});

const NESTED_USER_NAMESPACE_PROBE = spawnSync("/usr/bin/bwrap", [
  "--unshare-user",
  "--unshare-pid",
  "--dev-bind",
  "/",
  "/",
  "--proc",
  "/proc",
  "--",
  "/usr/bin/bwrap",
  "--unshare-user",
  "--ro-bind",
  "/",
  "/",
  "--",
  "/usr/bin/true",
], { env: {}, encoding: "utf8" });
const hostNestsUserNamespaces = NESTED_USER_NAMESPACE_PROBE.status === 0;
test(
  hostNestsUserNamespaces
    ? "--proc runs a nested bwrap, which a read-only host /proc would refuse"
    : `--proc runs a nested bwrap: not run, HOST_CANNOT_NEST_USER_NAMESPACES (bwrap inside bwrap fails on this host without the launcher: ${NESTED_USER_NAMESPACE_PROBE.stderr.trim()})`,
  { skip: !hostNestsUserNamespaces },
  () => {
    const nested = launch([
      "--ro-root",
      "--proc",
      "--",
      "/usr/bin/bwrap",
      "--unshare-user",
      "--unshare-pid",
      "--proc",
      "/proc",
      "--ro-bind",
      "/usr",
      "/usr",
      "--symlink",
      "usr/lib",
      "/lib",
      "--symlink",
      "usr/lib",
      "/lib64",
      "--symlink",
      "usr/bin",
      "/bin",
      "--",
      CAT,
      "/proc/self/comm",
    ]);
    assertEquals(nested.code, 0, nested.err);
    assertEquals(nested.out.trim(), "cat");
    const withoutProc = launch([
      "--ro-root",
      "--",
      "/usr/bin/bwrap",
      "--unshare-user",
      "--proc",
      "/proc",
      "--ro-bind",
      "/usr",
      "/usr",
      "--",
      CAT,
    ]);
    assert(withoutProc.code !== 0);
  },
);

test("--proc forwards TERM to the command so it can drain, and returns its status", async () => {
  const child = spawn(
    source,
    [
      "--ro-root",
      "--proc",
      "--",
      "/usr/bin/bash",
      "-c",
      'trap "echo drained; exit 9" TERM; echo ready; while :; do read -t 0.2 line || true; done',
    ],
    { env: {}, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  child.stdout.on("data", (chunk) => out += chunk);
  const deadline = Date.now() + 15_000;
  while (!out.includes("ready") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assertStringIncludes(out, "ready");
  process.kill(child.pid!, "SIGTERM");
  const code = await new Promise((resolve) => child.once("close", resolve));
  assertEquals(code, 9);
  assertStringIncludes(out, "drained");
});

test("the read-only root passes only the named variables, without the PWD bwrap sets", () => {
  const run = launch(["--ro-root", "--env", "KEEP", "--", ENV], {
    env: { KEEP: "1", DROP: "2" },
  });
  assertEquals(run.code, 0, run.err);
  assertEquals(run.out.trim().split("\n"), ["KEEP=1"]);
});

const LOADER = "/lib64/ld-linux-x86-64.so.2";

function debianLoaderLayout(directory: string, script: string, tail: string[]) {
  const ldd = join(directory, "ldd");
  writeFileSync(
    ldd,
    [
      "#!/usr/bin/bash",
      "set -o pipefail",
      "/opt/ldd \"$@\" 2>&1 | /usr/bin/sed -E 's#^([[:space:]]*/lib64/ld-linux-x86-64\\.so\\.2) => [^ ]+#\\1#'",
      "",
    ].join("\n"),
  );
  chmodSync(ldd, 0o755);
  const usr = readdirSync("/usr").filter((name) => name !== "lib64")
    .flatMap((name) => ["--ro-bind", `/usr/${name}`, `/usr/${name}`]);
  return [
    "--unshare-user",
    "--tmpfs",
    "/",
    ...usr,
    "--dir",
    "/usr/lib64",
    "--symlink",
    "/usr/lib/ld-linux-x86-64.so.2",
    "/usr/lib64/ld-linux-x86-64.so.2",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/bin",
    "/sbin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--ro-bind",
    "/etc",
    "/etc",
    "--tmpfs",
    "/tmp",
    "--ro-bind",
    "/usr/bin/ldd",
    "/opt/ldd",
    "--ro-bind",
    ldd,
    "/usr/bin/ldd",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--ro-bind",
    script,
    "/launch.sh",
    "--",
    ENV,
    "-i",
    ...tail,
  ];
}

function inDebianLoaderLayout(script: string, tail: string[]): Result {
  const directory = scratch();
  try {
    const run = spawnSync(
      "/usr/bin/bwrap",
      debianLoaderLayout(directory, script, tail),
      { env: {}, encoding: "utf8" },
    );
    return { code: run.status, out: run.stdout, err: run.stderr };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const debianLoaderLayoutBuilds = existsSync(LOADER) &&
  existsSync("/usr/lib/ld-linux-x86-64.so.2") &&
  inDebianLoaderLayout(source, ["/usr/bin/ldd", "/usr/bin/true"]).out
    .includes(`${LOADER} (`);

test(
  "a loader whose parent is a symlink to a directory the sandbox lacks still runs",
  { skip: !debianLoaderLayoutBuilds },
  () => {
    const result = inDebianLoaderLayout(source, [
      "/launch.sh",
      "--exec",
      "/usr/bin/true",
      "--",
      "/usr/bin/true",
    ]);
    assertEquals(result.code, 0, result.err);
  },
);

test("an exec named through a symlinked directory outside the system links runs", () => {
  const directory = scratch();
  try {
    const real = join(directory, "real");
    mkdirSync(real);
    copyFileSync("/usr/bin/true", join(real, "prog"));
    chmodSync(join(real, "prog"), 0o755);
    const linked = spawnSync("/usr/bin/ln", [
      "-s",
      real,
      join(directory, "link"),
    ]);
    assertEquals(linked.status, 0);
    const program = join(directory, "link", "prog");
    const result = launch(["--exec", program, "--", program]);
    assertEquals(result.code, 0, result.err);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
