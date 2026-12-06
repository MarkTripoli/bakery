import process from "node:process";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
const memory = new WebAssembly.Memory({ initial: 1, maximum: 65_536 });
for (;;) {
  memory.grow(256);
  new Uint8Array(memory.buffer).fill(1, memory.buffer.byteLength - 4096);
}
