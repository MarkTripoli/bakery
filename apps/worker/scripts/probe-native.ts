import process from "node:process";
import { createNativeExecutor } from "../src/executor.ts";

const executor = createNativeExecutor({
  cgroupRoot: process.env.BAKERY_WORKER_CGROUP_ROOT,
  stateDir: process.env.BAKERY_WORKER_STATE_DIR,
});
await executor.initialize();
console.log("NATIVE_WORKER_CGROUP_AND_BWRAP_PROVED");
