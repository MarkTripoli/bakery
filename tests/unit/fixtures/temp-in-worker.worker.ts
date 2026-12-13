import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";

mkdtempSync(join(tmpdir(), "bakery-fixture-worker-"));
parentPort?.postMessage("made");
