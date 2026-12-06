import process from "node:process";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
process.stdout.write(new Uint8Array(18 * 1024 * 1024));
