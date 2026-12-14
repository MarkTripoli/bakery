import { writeFile } from "node:fs/promises";
import process from "node:process";
import {
  createNativeExecutor,
  type NativeActionDefinition,
} from "../../apps/worker/src/executor.ts";
import type { NativeOutputSink } from "../../apps/worker/src/native-output.ts";
import { nodeFixtureArguments } from "../helpers/native-fixture-runtime.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";

const [cgroupRoot, stateDir, markerPath, crashWindow] = process.argv.slice(2);
if (!cgroupRoot || !stateDir || !markerPath) {
  throw new Error("NATIVE_CHILD_ARGUMENTS_REQUIRED");
}

const pauseAtCrashWindow = async (phase: string): Promise<void> => {
  await writeFile(
    markerPath,
    JSON.stringify({ phase, pid: process.pid }),
  );
  setInterval(() => undefined, 1000);
  await new Promise(() => undefined);
};

const script = crashWindow === "after-remove" ? "process.exit(0);" : [
  "await new Promise((resolve) => process.stdout.write(JSON.stringify({ pid: process.pid }), resolve));",
  "setInterval(() => {}, 1000);",
].join("\n");
const action: NativeActionDefinition = {
  action: "harness.implement",
  executable: process.execPath,
  args: nodeFixtureArguments(script),
};
const executor = createNativeExecutor({
  cgroupRoot,
  stateDir,
  actions: [action],
  terminationGraceMs: 600,
  probeIntervalMs: 10,
  testHooks: crashWindow === "after-create"
    ? { afterCgroupCreated: () => pauseAtCrashWindow("after-create") }
    : crashWindow === "after-remove"
    ? { afterCgroupRemoved: () => pauseAtCrashWindow("after-remove") }
    : undefined,
});
const output: NativeOutputSink = {
  async write(channel, chunk) {
    if (channel === "stdout") await writeFile(markerPath, chunk);
  },
  sourceLost() {
    return Promise.resolve();
  },
};
await executor.execute(
  localAssignment(),
  new AbortController().signal,
  output,
);
