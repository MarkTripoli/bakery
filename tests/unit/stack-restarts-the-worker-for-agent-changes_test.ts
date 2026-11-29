import { assertEquals } from "@std/assert";
import {
  createStackServices,
  statusAfterRestarts,
} from "../../scripts/run-stack.ts";
import { AGENTS_CHANGED_EXIT_CODE } from "../../apps/worker/src/config.ts";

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

Deno.test("a worker that exits for an agent change is started again", async () => {
  assertEquals(
    await run([AGENTS_CHANGED_EXIT_CODE, AGENTS_CHANGED_EXIT_CODE, 1], 75),
    [1, 2],
  );
});

Deno.test("any other exit, another service or a stopping stack ends the run", async () => {
  assertEquals(await run([1], 75), [1, 0]);
  assertEquals(await run([75], undefined), [75, 0]);
  assertEquals(await run([75], 75, true), [75, 0]);
});

Deno.test("a worker that cannot be started again ends the run with its own exit", async () => {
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

Deno.test("only the worker service is restarted for agent changes", () => {
  const services = createStackServices({
    mode: "dev",
    root: `${Deno.cwd()}/`,
    inherited: {
      PATH: "/usr/bin",
      HOME: "/tmp/bakery-stack-home",
      BAKERY_WORKER_PROFILE: "worker",
      BAKERY_WORKER_STATE_DIR: "/tmp/bakery-stack-state",
    },
    denoPath: Deno.execPath(),
  });
  assertEquals(services.map((service) => service.restartExitCode), [
    undefined,
    AGENTS_CHANGED_EXIT_CODE,
    undefined,
  ]);
});
