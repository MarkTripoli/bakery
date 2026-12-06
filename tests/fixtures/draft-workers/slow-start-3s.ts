import process from "node:process";
import {
  decodeFrames,
  encodeFrames,
  executeDraftWorkerFrames,
} from "../../../apps/server/src/modules/knowledge/draft-import-worker.ts";

await new Promise((resolve) => setTimeout(resolve, 3_000));
process.stdout.write("READY\n");
const chunks: Uint8Array[] = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = new Uint8Array(Buffer.concat(chunks));
const output = await executeDraftWorkerFrames(decodeFrames(input));
process.stdout.write(encodeFrames(output));
