import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { execFile, execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { NODE_REQUIREMENT_MESSAGE } from "../../packages/worker-bootstrap/src/index.ts";
import {
  CGROUP_FAILED_EXIT_CODE,
  CGROUP_FAILED_MESSAGE,
  launcherFor,
  type LauncherOptions,
} from "../../packages/worker-bootstrap/scripts/worker-launcher.ts";
import {
  buildWorkerPayload,
  WORKER_BUNDLES,
  WORKER_LAUNCH_ENTRY,
} from "../../packages/worker-bootstrap/scripts/build-worker-release.ts";

const run = promisify(execFile);
const ENTRY = "bin/run.sh";
const NODE = execFileSync("sh", ["-c", "node -p process.execPath"], {
  encoding: "utf8",
}).trim();
const NODE_DIRECTORY = dirname(NODE);
type Outcome = { code: number; stdout: string; stderr: string };

async function outcome(
  file: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
): Promise<Outcome> {
  try {
    const { stdout, stderr } = await run(file, args, { env, cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

async function fakePayload(work: string, script: string): Promise<Uint8Array> {
  const stage = join(work, "stage");
  await mkdir(join(stage, "bin"), { recursive: true });
  await writeFile(join(stage, ENTRY), script, { mode: 0o755 });
  await run("tar", ["-czf", join(work, "payload.tgz"), "-C", stage, "."]);
  return new Uint8Array(await readFile(join(work, "payload.tgz")));
}

async function withLauncher(
  work: (dir: string, launcher: string, payload: Uint8Array) => Promise<void>,
  script =
    '#!/bin/sh\nprintf "ran:%s|" "$@"\nprintf "node:%s" "$(command -v node)"\n',
  options: (dir: string) => LauncherOptions = () => ({}),
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-launcher-"));
  try {
    const payload = await fakePayload(dir, script);
    const launcher = join(dir, "app", "bakery-worker");
    await mkdir(dirname(launcher));
    await writeFile(launcher, launcherFor(payload, ENTRY, options(dir)));
    await chmod(launcher, 0o755);
    await work(dir, launcher, payload);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const cleanEnv = (dir: string, path: string) => ({
  HOME: join(dir, "home"),
  PATH: path,
});

const nodeEnv = (dir: string) =>
  cleanEnv(dir, `${NODE_DIRECTORY}:/usr/bin:/bin`);

async function unpackedFolders(base: string): Promise<string[]> {
  return (await readdir(base)).filter((name) =>
    name.startsWith(".bakery-worker-")
  ).sort();
}

async function aged(path: string, minutes: number): Promise<void> {
  const at = new Date(Date.now() - minutes * 60_000);
  await utimes(path, at, at);
}

test("the launcher refuses with the Node message when node is absent or older than 24", async () => {
  await withLauncher(async (dir, launcher) => {
    const empty = join(dir, "empty-bin");
    await mkdir(empty);
    const absent = await outcome(launcher, [], cleanEnv(dir, empty), dir);
    const fakeBin = join(dir, "old-node");
    await mkdir(fakeBin);
    await writeFile(join(fakeBin, "node"), "#!/bin/sh\necho 22\n", {
      mode: 0o755,
    });
    const old = await outcome(launcher, [], cleanEnv(dir, fakeBin), dir);
    for (const result of [absent, old]) {
      assertEquals(result.code, 69);
      assertEquals(result.stderr.trim(), NODE_REQUIREMENT_MESSAGE);
      assertEquals(result.stdout, "");
    }
    assertEquals((await readdir(dirname(launcher))).length, 1);
  });
});

test("the launcher unpacks once next to itself, reuses it, and execs the entry with the arguments", async () => {
  await withLauncher(async (dir, launcher) => {
    const env = nodeEnv(dir);
    const first = await outcome(launcher, ["a b", "--c"], env, dir);
    assertEquals(first.code, 0, first.stderr);
    assertEquals(first.stdout, `ran:a b|ran:--c|node:${NODE}`);
    const unpacked = await unpackedFolders(dirname(launcher));
    assertEquals(unpacked.length, 1);
    assert(/^\.bakery-worker-[0-9a-f]{64}$/.test(unpacked[0]!));
    const entry = join(dirname(launcher), unpacked[0]!, ENTRY);
    const written = (await stat(entry)).ino;
    const second = await outcome(launcher, [], env, dir);
    assertEquals(second.code, 0, second.stderr);
    assertEquals((await stat(entry)).ino, written);
    assertEquals((await readdir(dirname(launcher))).length, 2);
  });
});

test("an unpacked copy that no longer matches or is open to others is unpacked again", async () => {
  await withLauncher(async (dir, launcher) => {
    const env = nodeEnv(dir);
    const underOpenUmask = () =>
      outcome("/bin/sh", ["-c", 'umask 002; exec "$0"', launcher], env, dir);
    const first = await underOpenUmask();
    assertEquals(first.code, 0, first.stderr);
    const [name] = await unpackedFolders(dirname(launcher));
    const folder = join(dirname(launcher), name!);
    const entry = join(folder, ENTRY);
    for (const path of [folder, join(folder, "bin"), entry]) {
      assertEquals((await stat(path)).mode & 0o022, 0, path);
    }
    const changes: Record<string, () => Promise<unknown>> = {
      "a changed file": () => writeFile(entry, '#!/bin/sh\nprintf "changed"\n'),
      "an added file": () => writeFile(join(folder, "bin", "extra"), "x"),
      "an added link": () =>
        run("ln", ["-s", "/etc/hostname", join(folder, "link")]),
      "a group-writable file": () => chmod(entry, 0o775),
      "a group-writable folder": () => chmod(folder, 0o770),
      "a missing marker": () => rm(join(folder, ".complete")),
    };
    for (const [change, apply] of Object.entries(changes)) {
      await apply();
      const again = await underOpenUmask();
      assertEquals(again.code, 0, `${change}: ${again.stderr}`);
      assertEquals(again.stdout, first.stdout, change);
      assertEquals(
        (await readdir(folder)).sort(),
        [".complete", "bin"],
        change,
      );
      assertEquals(await readdir(join(folder, "bin")), ["run.sh"], change);
      for (const path of [folder, entry]) {
        assertEquals((await stat(path)).mode & 0o022, 0, change);
      }
      assertEquals(await unpackedFolders(dirname(launcher)), [name], change);
    }
  });
});

test("stale unpack folders and older releases are removed, keeping one previous release", async () => {
  await withLauncher(async (dir, launcher) => {
    const base = dirname(launcher);
    const release = (digit: string) => `.bakery-worker-${digit.repeat(64)}`;
    const folders: Record<string, number> = {
      ".bakery-worker-unpack.stale000": 120,
      ".bakery-worker-unpack.recent00": 1,
      [release("a")]: 3000,
      [release("b")]: 2000,
      [release("c")]: 1000,
      ".bakery-worker-notes": 3000,
    };
    for (const [name, minutes] of Object.entries(folders)) {
      await mkdir(join(base, name));
      await aged(join(base, name), minutes);
    }
    const result = await outcome(launcher, [], nodeEnv(dir), dir);
    assertEquals(result.code, 0, result.stderr);
    const left = await unpackedFolders(base);
    const current = left.filter((name) =>
      /^\.bakery-worker-[0-9a-f]{64}$/.test(name) && !(name in folders)
    );
    assertEquals(current.length, 1);
    assertEquals(
      left,
      [
        ".bakery-worker-notes",
        ".bakery-worker-unpack.recent00",
        release("c"),
        current[0]!,
      ].sort(),
    );
  });
});

test("an unpack that is interrupted or fails leaves no folder behind", async () => {
  await withLauncher(async (dir, launcher) => {
    const bin = join(dir, "interrupting-bin");
    await mkdir(bin);
    await writeFile(join(bin, "tail"), "#!/bin/sh\nkill -TERM $PPID\n", {
      mode: 0o755,
    });
    const interrupted = await outcome(
      launcher,
      [],
      cleanEnv(dir, `${bin}:${NODE_DIRECTORY}:/usr/bin:/bin`),
      dir,
    );
    assertEquals(interrupted.code, 143, interrupted.stderr);
    assertEquals(await readdir(dirname(launcher)), ["bakery-worker"]);
    await writeFile(join(bin, "tar"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    await rm(join(bin, "tail"));
    const failed = await outcome(
      launcher,
      [],
      cleanEnv(dir, `${bin}:${NODE_DIRECTORY}:/usr/bin:/bin`),
      dir,
    );
    assertEquals(failed.code, 73);
    assertEquals(await readdir(dirname(launcher)), ["bakery-worker"]);
    assertEquals(
      await readdir(join(dir, "home", ".cache", "bakery-worker")),
      [],
    );
  });
});

const PRINT_CGROUP =
  '#!/bin/sh\nprintf "%s|%s" "${BAKERY_WORKER_CGROUP_ROOT:-unset}" "${BAKERY_VERSION:-unset}"\n';

const fakeCgroup = (dir: string) => ({
  membership: join(dir, "membership"),
  mount: join(dir, "cgroup"),
});

test("a service launch takes its control group from the unit and stamps the release", async () => {
  await withLauncher(
    async (dir, launcher) => {
      const { membership, mount } = fakeCgroup(dir);
      const unit = join(mount, "system.slice", "bakery-worker.service");
      await mkdir(unit, { recursive: true });
      await writeFile(
        membership,
        "0::/system.slice/bakery-worker.service/supervisor\n",
      );
      const service = await outcome(launcher, [], nodeEnv(dir), dir);
      assertEquals(service.code, 0, service.stderr);
      assertEquals(service.stdout, `${unit}|1.2.3`);
      assertEquals(
        await readFile(join(unit, "cgroup.subtree_control"), "utf8"),
        "+pids +memory\n",
      );
      const chosen = await outcome(
        launcher,
        [],
        { ...nodeEnv(dir), BAKERY_WORKER_CGROUP_ROOT: "/chosen" },
        dir,
      );
      assertEquals(chosen.stdout, "/chosen|1.2.3");
      await writeFile(membership, "0::/user.slice/shell.scope\n");
      const shell = await outcome(launcher, [], nodeEnv(dir), dir);
      assertEquals(shell.stdout, "unset|1.2.3");
      await writeFile(membership, "0::/missing.service/supervisor\n");
      const refused = await outcome(launcher, [], nodeEnv(dir), dir);
      assertEquals(refused.code, CGROUP_FAILED_EXIT_CODE);
      assertEquals(refused.stderr.trim(), CGROUP_FAILED_MESSAGE);
    },
    PRINT_CGROUP,
    (dir) => ({ release: "1.2.3", cgroup: fakeCgroup(dir) }),
  );
});

test("BAKERY_NODE picks the node the worker runs with", async () => {
  await withLauncher(async (dir, launcher) => {
    const result = await outcome(
      launcher,
      [],
      { ...cleanEnv(dir, "/usr/bin:/bin"), BAKERY_NODE: NODE },
      dir,
    );
    assertEquals(result.code, 0, result.stderr);
    assertEquals(result.stdout, `ran:|node:${NODE}`);
  });
});

test("a damaged payload is refused and nothing is unpacked", async () => {
  await withLauncher(async (dir, launcher, payload) => {
    const bytes = await readFile(launcher);
    bytes[bytes.byteLength - payload.byteLength + 20] ^= 0xff;
    await writeFile(launcher, bytes);
    const result = await outcome(
      launcher,
      [],
      cleanEnv(dir, `${NODE_DIRECTORY}:/usr/bin:/bin`),
      dir,
    );
    assertEquals(result.code, 65);
    assertEquals(result.stdout, "");
    assertEquals(await readdir(dirname(launcher)), ["bakery-worker"]);
  });
});

test("the launcher falls back to the cache under HOME when its own folder is read-only", async () => {
  await withLauncher(async (dir, launcher) => {
    await chmod(dirname(launcher), 0o555);
    try {
      const result = await outcome(
        launcher,
        ["x"],
        cleanEnv(dir, `${NODE_DIRECTORY}:/usr/bin:/bin`),
        dir,
      );
      assertEquals(result.code, 0, result.stderr);
      assert(result.stdout.startsWith("ran:x|"));
      const cached = await readdir(
        join(dir, "home", ".cache", "bakery-worker"),
      );
      assertEquals(
        cached.filter((name) => name.startsWith(".bakery-worker-")).length,
        1,
      );
    } finally {
      await chmod(dirname(launcher), 0o755);
    }
  });
});

test("the real worker payload runs a Node child under its guards and uses BAKERY_NODE", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-worker-guard-"));
  try {
    await writeFile(join(dir, "payload.tgz"), await buildWorkerPayload());
    const root = join(dir, "root");
    await mkdir(root);
    await run("tar", ["-xzf", join(dir, "payload.tgz"), "-C", root]);
    const probe = join(dir, "probe.mjs");
    await writeFile(
      probe,
      `import { spawnSync } from "node:child_process";
const child = spawnSync(process.execPath, ["-e", 'try { require("node:net").connect(80, "192.0.2.1") } catch (error) { process.stdout.write(error.code) }'], { encoding: "utf8" });
process.stdout.write(\`\${child.status}|\${child.stdout}\`);
`,
    );
    const guarded = await outcome(
      NODE,
      ["--import", "./src/net-guard-bootstrap.ts", probe],
      {
        ...nodeEnv(dir),
        BAKERY_WORKER_NET_ALLOW: "",
        BAKERY_WORKER_RUN_ALLOW: NODE,
      },
      join(root, "apps/worker"),
    );
    assertEquals(guarded.code, 0, guarded.stderr);
    assertEquals(guarded.stdout, "0|ERR_NET_NOT_ALLOWED");

    const decoy = join(dir, "decoy-bin");
    await mkdir(decoy);
    await writeFile(join(decoy, "node"), "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    const plan = await outcome(
      join(root, WORKER_LAUNCH_ENTRY),
      ["--print-plan"],
      {
        ...cleanEnv(dir, `${decoy}:/usr/bin:/bin`),
        BAKERY_NODE: NODE,
        BAKERY_SERVER_URL: "https://bakery.example",
        BAKERY_WORKER_STATE_DIR: join(dir, "state"),
      },
      dir,
    );
    assertEquals(plan.code, 0, plan.stderr);
    assert(plan.stdout.split("\n").includes(NODE), plan.stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the real worker payload holds run-worker.sh, the launchers and every bundled worker entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-worker-payload-"));
  try {
    await writeFile(join(dir, "payload.tgz"), await buildWorkerPayload());
    const { stdout } = await run("tar", ["-tzf", join(dir, "payload.tgz")], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const names = new Set(
      stdout.split("\n").map((name) => name.replace(/^\.\//, "")),
    );
    for (
      const expected of [
        WORKER_LAUNCH_ENTRY,
        "apps/worker/scripts/worker-sandbox.sh",
        ...WORKER_BUNDLES,
        "infra/exec-boundary/launch.sh",
        "infra/exec-boundary/egress.sh",
        "infra/exec-boundary/egress-inner.sh",
        "apps/worker/package.json",
      ]
    ) assert(names.has(expected), `payload lacks ${expected}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
