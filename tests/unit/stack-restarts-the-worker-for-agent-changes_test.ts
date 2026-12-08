import { assertEquals } from "../helpers/assert.ts";
import {
  createStackServices,
  statusAfterRestarts,
} from "../../scripts/run-stack.ts";
import { AGENTS_CHANGED_EXIT_CODE } from "../../apps/worker/src/config.ts";
import process from "node:process";
import { writeFile, readFile, rm } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";

const exits = (code: number) => ({
  status: Promise.resolve({ success: code === 0, code, signal: null }),
});

async function run(
  codes: number[],
  restartExitCode: number | undefined,
  stopping = false,
) {
  const remaining = [...codes];
  let spawns = 0;
  const status = await statusAfterRestarts(
    exits(remaining.shift()!),
    restartExitCode,
    () => {
      spawns += 1;
      return exits(remaining.shift()!);
    },
    () => stopping,
  );
  return [status.code, spawns];
}

test("a worker that exits for an agent change is started again", async () => {
  assertEquals(
    await run([AGENTS_CHANGED_EXIT_CODE, AGENTS_CHANGED_EXIT_CODE, 1], 75),
    [1, 2],
  );
});

test("any other exit, another service or a stopping stack ends the run", async () => {
  assertEquals(await run([1], 75), [1, 0]);
  assertEquals(await run([75], undefined), [75, 0]);
  assertEquals(await run([75], 75, true), [75, 0]);
});

test("a worker that cannot be started again ends the run with its own exit", async () => {
  const status = await statusAfterRestarts(
    exits(75),
    75,
    () => {
      throw new Error("SPAWN_FAILED");
    },
    () => false,
  );
  assertEquals(status.code, 75);
});

test("only the worker service is restarted for agent changes", () => {
  const services = createStackServices({
    mode: "dev",
    root: `${process.cwd()}/`,
    inherited: {
      PATH: "/usr/bin",
      HOME: "/tmp/bakery-stack-home",
      BAKERY_WORKER_PROFILE: "worker",
      BAKERY_WORKER_STATE_DIR: "/tmp/bakery-stack-state",
    },
  });
  assertEquals(services.map((service) => service.restartExitCode), [
    undefined,
    AGENTS_CHANGED_EXIT_CODE,
    undefined,
  ]);
});

test("a running stack restarts the worker and stops cleanly on SIGTERM", async () => {
  const directory = await makeTempDir({ prefix: "bakery-stack-" });
  try {
    const starts = `${directory}/starts`;
    const runner = new URL("../../scripts/run-stack.ts", import.meta.url).href;
    const service = (script: string) => ({
      command: "bash",
      args: ["-c", script],
      cwd: directory,
      clearEnv: false,
      env: {},
    });
    const services = [
      service("exec sleep 60"),
      {
        ...service(
          `echo >> ${starts}; [ $(wc -l < ${starts}) -ge 3 ] && exec sleep 60; exit 75`,
        ),
        restartExitCode: 75,
      },
    ];
    await writeFile(
      `${directory}/stack.ts`,
      `import { runStack } from "${runner}";
await runStack("dev", () => (${JSON.stringify(services)}));
`,
    );
    const stack = spawn("node", [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      `${directory}/stack.ts`,
    ], {
      env: { ...process.env, BAKERY_WORKER_PROFILE: "" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const output = Promise.all([once(stack, "exit"), text(stack.stderr)]);
    const started = () =>
      readFile(starts, "utf8").then(
        (text) => text.split("\n").length - 1,
        () => 0,
      );
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline && await started() < 3) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const reached = await started();
    spawnSync("/usr/bin/kill", ["-TERM", String(stack.pid)]);
    const [[code], stderr] = await output;
    assertEquals(reached, 3);
    assertEquals([code, stderr], [0, ""]);
  } finally {
    await rm(directory, { recursive: true });
  }
});
