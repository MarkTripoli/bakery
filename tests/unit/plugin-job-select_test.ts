import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  jobCommand,
  PLUGIN_JOB_CAPABILITY,
  selectPluginRuntime,
} from "../../apps/worker/src/plugin-job-select.ts";
import type { ContainmentRuntime } from "../../apps/worker/src/plugin-job-runtime.ts";
import { readFile } from "node:fs/promises";

/**
 * Which runtime a worker runs plugin jobs in, and when it runs none (#29,
 * B14.02): a runtime must be switched on AND prove its boundary on this host.
 */

function fake(name: string, supported: boolean, probed: string[]) {
  return (): ContainmentRuntime => ({
    name,
    probe: () => {
      probed.push(name);
      return Promise.resolve(
        supported
          ? { supported: true, runtime: name }
          : { supported: false, runtime: name, reason: `${name} cannot` },
      );
    },
    start: () => Promise.reject(new Error("not started in this test")),
  });
}

test("with nothing enabled no runtime is chosen and none is even probed", async () => {
  const probed: string[] = [];
  const choice = await selectPluginRuntime({}, {
    docker: fake("docker", true, probed),
    bwrap: fake("bwrap", true, probed),
  });
  assertEquals(choice.kind, "none");
  assertEquals(probed, []);
  assertEquals(
    (choice as { reasons: readonly string[] }).reasons,
    ["plugin jobs are not enabled on this worker"],
  );
});

test("an enabled runtime that proves its boundary is chosen; a disabled one is never probed", async () => {
  const probed: string[] = [];
  const choice = await selectPluginRuntime(
    { BAKERY_PLUGIN_JOBS_DOCKER: "1" },
    {
      docker: fake("docker", true, probed),
      bwrap: fake("bwrap", true, probed),
    },
  );
  assertEquals(choice.kind, "selected");
  assertEquals(
    (choice as { runtime: ContainmentRuntime }).runtime.name,
    "docker",
  );
  assertEquals(probed, ["docker"]);
});

test("docker is tried before bubblewrap, and a failed probe falls through to the next", async () => {
  const probed: string[] = [];
  const choice = await selectPluginRuntime(
    { BAKERY_PLUGIN_JOBS_DOCKER: "1", BAKERY_PLUGIN_JOBS_BWRAP: "1" },
    {
      docker: fake("docker", false, probed),
      bwrap: fake("bwrap", true, probed),
    },
  );
  assertEquals(
    (choice as { runtime: ContainmentRuntime }).runtime.name,
    "bwrap",
  );
  assertEquals(probed, ["docker", "bwrap"]);
});

test("when every enabled runtime fails its probe none is chosen and each reason is kept", async () => {
  const probed: string[] = [];
  const choice = await selectPluginRuntime(
    { BAKERY_PLUGIN_JOBS_DOCKER: "1", BAKERY_PLUGIN_JOBS_BWRAP: "1" },
    {
      docker: fake("docker", false, probed),
      bwrap: fake("bwrap", false, probed),
    },
  );
  assertEquals(choice.kind, "none");
  assertEquals(
    (choice as { reasons: readonly string[] }).reasons,
    ["docker: docker cannot", "bwrap: bwrap cannot"],
  );
});

test("only the exact flag value 1 enables a runtime", async () => {
  for (const value of ["", "0", "true", "yes", " 1", "1 "]) {
    const probed: string[] = [];
    const choice = await selectPluginRuntime(
      { BAKERY_PLUGIN_JOBS_DOCKER: value },
      { docker: fake("docker", true, probed) },
    );
    assertEquals(choice.kind, "none", JSON.stringify(value));
    assertEquals(probed, []);
  }
});

test("the job command is the configured runner, or a locked-down node, then the entry under /code", () => {
  assertEquals(jobCommand({}, "jobs/a.js"), [
    "node",
    "--permission",
    "--allow-fs-read=/code",
    "/code/jobs/a.js",
  ]);
  assertEquals(
    jobCommand({ BAKERY_PLUGIN_JOB_COMMAND: "node  --check" }, "x.js"),
    ["node", "--check", "/code/x.js"],
  );
  assertEquals(
    jobCommand({ BAKERY_PLUGIN_JOB_COMMAND: "   " }, "x.js")[0],
    "node",
  );
});

test("the default job command runs the entry and lets it read only its own code", async () => {
  const root = await mkdtemp(join(tmpdir(), "plugin-command-"));
  try {
    const mount = join(root, "code");
    await mkdir(mount);
    await writeFile(join(root, "outside.txt"), "outside");
    await writeFile(
      join(mount, "main.js"),
      `let outside = "read";
try { require("node:fs").readFileSync(${
        JSON.stringify(join(root, "outside.txt"))
      }); } catch (error) { outside = error.code; }
console.log("job ran, outside " + outside);`,
    );
    const [program, ...args] = jobCommand({}, "main.js", mount);
    const { stdout } = await promisify(execFile)(program, args);
    assertEquals(stdout.trim(), "job ran, outside ERR_ACCESS_DENIED");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("the capability a worker advertises is the one the action requires", async () => {
  const transport = JSON.parse(
    await readFile("docs/technical-design/transport-schemas.json", "utf8"),
  );
  assertEquals(
    transport.workerActions["plugin.job"].capabilities,
    [PLUGIN_JOB_CAPABILITY],
  );
});
