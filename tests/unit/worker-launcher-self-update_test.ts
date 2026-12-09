import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  launcherFor,
  SELF_CHECK_PASSED_MESSAGE,
} from "../../packages/worker-bootstrap/scripts/worker-launcher.ts";

const run = promisify(execFile);
const NO_CGROUP = {
  membership: "/nonexistent/cgroup",
  mount: "/sys/fs/cgroup",
};
const OLD = "0.0.1-linux-x64";
const NEW = "0.0.2-linux-x64";

async function payload(work: string, said: string, check: string) {
  const stage = join(work, `stage-${said}`);
  await mkdir(stage, { recursive: true });
  await writeFile(join(stage, "run.sh"), `#!/bin/sh\necho ${said}\n`);
  await chmod(join(stage, "run.sh"), 0o755);
  await writeFile(join(stage, "check.mjs"), check);
  await writeFile(join(stage, "package.json"), '{"type":"module"}\n');
  const archive = join(work, `${said}.tgz`);
  await run("tar", ["-czf", archive, "-C", stage, "."]);
  return new Uint8Array(await readFile(archive));
}

async function release(
  root: string,
  work: string,
  name: string,
  said: string,
  check = "",
) {
  const dir = join(root, "releases", name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "bakery-worker");
  await writeFile(
    file,
    launcherFor(await payload(work, said, check), "run.sh", {
      cgroup: NO_CGROUP,
      selfCheckModule: "check.mjs",
    }),
  );
  await chmod(file, 0o755);
  return file;
}

async function setup() {
  const work = await mkdtemp(join(tmpdir(), "bakery-launcher-update-"));
  const root = join(work, "root");
  await release(root, work, OLD, "old");
  await release(root, work, NEW, "new");
  await symlink(join("releases", NEW), join(root, "current"));
  await writeFile(
    join(root, "update-trial.json"),
    JSON.stringify({ from: OLD, to: NEW, starts: 0 }) + "\n",
  );
  return { work, root };
}

const env = (work: string) => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: work,
});

test("the launcher counts starts under a trial and goes back to the previous release on the third", async () => {
  const { work, root } = await setup();
  try {
    const start = () =>
      run(join(root, "current", "bakery-worker"), [], { env: env(work) });
    assertEquals((await start()).stdout.trim(), "new");
    assertEquals((await start()).stdout.trim(), "new");
    assertEquals(
      JSON.parse(await readFile(join(root, "update-trial.json"), "utf8"))
        .starts,
      2,
    );
    assertEquals((await start()).stdout.trim(), "old");
    assertEquals(await readlink(join(root, "current")), `releases/${OLD}`);
    assertEquals(
      JSON.parse(await readFile(join(root, "update-rolled-back.json"), "utf8")),
      { version: "0.0.2" },
    );
    assertEquals(
      await lstat(join(root, "update-trial.json")).catch(() => null),
      null,
    );
    assert((await lstat(join(root, "candidate", "bakery-worker"))).isFile());
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("without a trial the launcher runs the current release unchanged", async () => {
  const { work, root } = await setup();
  try {
    await rm(join(root, "update-trial.json"));
    for (let index = 0; index < 3; index += 1) {
      const out = await run(join(root, "current", "bakery-worker"), [], {
        env: env(work),
      });
      assertEquals(out.stdout.trim(), "new");
    }
    assertEquals(await readlink(join(root, "current")), `releases/${NEW}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("--self-check unpacks, loads the check module and exits 0 without counting a trial start or running the worker", async () => {
  const { work, root } = await setup();
  try {
    const out = await run(join(root, "releases", NEW, "bakery-worker"), [
      "--self-check",
    ], { env: env(work) });
    assertEquals(out.stdout.trim(), SELF_CHECK_PASSED_MESSAGE);
    assertEquals(
      JSON.parse(await readFile(join(root, "update-trial.json"), "utf8"))
        .starts,
      0,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("--self-check fails when the bundle does not load", async () => {
  const { work, root } = await setup();
  try {
    const broken = await release(
      root,
      work,
      "0.0.3-linux-x64",
      "broken",
      "throw new Error('broken');\n",
    );
    const failed = await run(broken, ["--self-check"], { env: env(work) })
      .then(() => false, () => true);
    assert(failed);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
