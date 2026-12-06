import process from "node:process";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
const specifier = ["https://jsr.io", "@std/assert/1.0.14/assert.ts"].join("/");
await import(specifier).catch(() => undefined);
process.exit(0);
