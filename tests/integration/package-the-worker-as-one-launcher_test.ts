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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { NODE_REQUIREMENT_MESSAGE } from "../../packages/worker-bootstrap/src/index.ts";
import { launcherFor } from "../../packages/worker-bootstrap/scripts/worker-launcher.ts";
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
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-launcher-"));
  try {
    const payload = await fakePayload(dir, script);
    const launcher = join(dir, "app", "bakery-worker");
    await mkdir(dirname(launcher));
    await writeFile(launcher, launcherFor(payload, ENTRY));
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
    const env = cleanEnv(dir, `${NODE_DIRECTORY}:/usr/bin:/bin`);
    const first = await outcome(launcher, ["a b", "--c"], env, dir);
    assertEquals(first.code, 0, first.stderr);
    assertEquals(first.stdout, `ran:a b|ran:--c|node:${NODE}`);
    const unpacked = (await readdir(dirname(launcher))).filter((name) =>
      name.startsWith(".bakery-worker-")
    );
    assertEquals(unpacked.length, 1);
    assert(/^\.bakery-worker-[0-9a-f]{64}$/.test(unpacked[0]!));
    await writeFile(
      join(dirname(launcher), unpacked[0]!, ENTRY),
      '#!/bin/sh\nprintf "reused"\n',
      { mode: 0o755 },
    );
    const second = await outcome(launcher, [], env, dir);
    assertEquals(second.stdout, "reused");
    assertEquals((await readdir(dirname(launcher))).length, 2);
  });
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
        ...WORKER_BUNDLES,
        "infra/exec-boundary/launch.sh",
        "infra/exec-boundary/egress.sh",
        "infra/exec-boundary/egress-inner.sh",
        "apps/worker/package.json",
      ]
    ) assert(names.has(expected), `payload lacks ${expected}`);
    assert(WORKER_BUNDLES.includes("apps/worker/src/main.ts"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
