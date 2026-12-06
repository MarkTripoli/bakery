import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";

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

Deno.test("a call with no command, a relative path or a bad name is a usage error", () => {
  assertEquals(launch([]).code, 64);
  assertEquals(launch(["--exec", CAT, "--", "cat"]).code, 64);
  assertEquals(launch(["--exec", "cat", "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT, "--env", "1BAD", "--", CAT]).code, 64);
  assertEquals(launch(["--ro-root", "--exec", CAT, "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT, "--hide", "/home", "--", CAT]).code, 64);
  assertEquals(launch(["--exec", CAT]).code, 64);
});

Deno.test("an allowlisted binary runs and an unlisted one, a shell included, is refused", () => {
  const listed = launch(["--exec", CAT, "--", CAT, "--version"]);
  assertEquals(listed.code, 0, listed.err);
  const shell = launch(["--exec", CAT, "--", SH, "-c", "exit 7"]);
  assertEquals(shell.code, 1);
  assertStringIncludes(shell.err, "execvp");
  const viaListedEnv = launch(["--exec", ENV, "--", ENV, SH, "-c", "exit 7"]);
  assert(viaListedEnv.code !== 7, JSON.stringify(viaListedEnv));
  assertEquals(viaListedEnv.code, 127);
});

Deno.test("only listed binaries are visible in the closed mode", () => {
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

Deno.test("only the named environment variables reach the command", () => {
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

Deno.test("with no bwrap the launcher refuses with 70 and the command never runs", () => {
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

Deno.test("a bwrap that fails its trial run is refused with 70 before the command runs", () => {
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

Deno.test("a missing listed binary or path is refused with 70", () => {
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

Deno.test("the read-only root refuses writes outside the rw binds and hides what it is told to", () => {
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

Deno.test("--no-net leaves only loopback and --hostname sets a private hostname", () => {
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
