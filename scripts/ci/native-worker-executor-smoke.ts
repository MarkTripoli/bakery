import { readFile } from "node:fs/promises";
import process from "node:process";
import {
  createNativeExecutor,
  type ExecutionOutcome,
} from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const [cgroupRoot, stateDir] = process.argv.slice(2);
if (!cgroupRoot || !stateDir) {
  throw new Error("NATIVE_CHILD_SMOKE_ARGS_INVALID");
}

const descendantScript = [
  'const { spawn } = require("node:child_process");',
  'spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {',
  'detached: true, stdio: "ignore"}).unref();',
  "setInterval(() => {}, 1000);",
].join("\n");

const executor = createNativeExecutor({
  cgroupRoot,
  stateDir,
  actions: [{
    action: "harness.smoke",
    executable: process.execPath,
    args: ["-e", descendantScript],
  }],
  terminationGraceMs: 2_000,
  probeIntervalMs: 25,
});
await executor.initialize?.();

const controller = new AbortController();
const execution = executor.execute(
  {
    action: "harness.smoke",
    attemptId: crypto.randomUUID(),
    fence: 1,
    skillRefs: [],
  } as unknown as JobAssignment,
  controller.signal,
);
setTimeout(() => controller.abort(), 1_000);
const outcome: ExecutionOutcome = await execution;
if (outcome.status !== "canceled") {
  throw new Error("NATIVE_CHILD_CLEANUP_UNEXPECTED_OUTCOME");
}
const cancellation = outcome.cancellation as Record<string, unknown>;
if (
  cancellation.cleanupStatus !== "complete" ||
  cancellation.terminationStatus !== "confirmed"
) {
  const identity = cancellation.executionIdentity as
    | Record<string, unknown>
    | undefined;
  const cgroupPath = identity?.cgroupPath;
  const evidence = typeof cgroupPath === "string"
    ? await Promise.all([
      readFile(`${cgroupPath}/cgroup.events`, "utf8").catch(() => ""),
      readFile(`${cgroupPath}/cgroup.procs`, "utf8").catch(() => ""),
    ])
    : ["", ""];
  throw new Error(
    `NATIVE_CHILD_CLEANUP_FAILED:${
      JSON.stringify({
        cancellation,
        cgroupEvents: evidence[0],
        cgroupProcs: evidence[1],
      })
    }`,
  );
}
const events = await readFile(`${cgroupRoot}/cgroup.events`, "utf8");
if (!events.split("\n").includes("populated 0")) {
  throw new Error("NATIVE_CHILD_DESCENDANT_REMAINS");
}
console.log("NATIVE_CHILD_CLEANUP_CONFIRMED");
process.exit(0);
