import { test } from "node:test";
import { Worker } from "node:worker_threads";

test("a Worker makes a temp dir the preload cannot see", async () => {
  const worker = new Worker(
    new URL("./temp-in-worker.worker.ts", import.meta.url),
  );
  await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  await worker.terminate();
});
