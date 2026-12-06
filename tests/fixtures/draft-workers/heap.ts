import process from "node:process";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}
const retained: { index: number; text: string }[][] = [];
for (let index = 0;; index += 1) {
  retained.push(
    Array.from({ length: 10_000 }, (_, item) => ({
      index: item,
      text: `${index}:${item}:${"x".repeat(32)}`,
    })),
  );
}
