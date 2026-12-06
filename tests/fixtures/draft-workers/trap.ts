import process from "node:process";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
throw new Error("deliberate worker trap");
