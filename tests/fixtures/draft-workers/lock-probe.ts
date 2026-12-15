import process from "node:process";
import { appendFile } from "node:fs/promises";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
const lockfile = new URL("../../../pnpm-lock.yaml", import.meta.url);
await appendFile(lockfile, "# written by a draft worker\n").catch(() =>
  undefined
);
process.exit(0);
