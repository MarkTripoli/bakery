import { parentPort } from "node:worker_threads";

Deno.makeTempDirSync({ prefix: "bakery-fixture-worker-" });
parentPort?.postMessage("made");
