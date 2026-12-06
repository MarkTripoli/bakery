import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";

const USAGE = "usage: <uuid> <frame.json> <out-prefix> [--spool-dir=<abs>]";
const SPOOL_OPTION = "--spool-dir=";

const [id, framePath, outPrefix, ...rest] = process.argv.slice(2);
if (!id || !framePath || !outPrefix) {
  console.error(USAGE);
  process.exit(64);
}
const spoolArguments = rest.filter((argument) =>
  argument.startsWith(SPOOL_OPTION)
);
if (spoolArguments.length !== rest.length) {
  console.error(
    `unexpected argument: ${
      rest.find((argument) => !argument.startsWith(SPOOL_OPTION))
    }`,
  );
  process.exit(64);
}

const launcher = fileURLToPath(
  new URL("../../infra/server-exec/artifact-probe.mjs", import.meta.url),
);
const frame = await readFile(framePath);

const child = spawn(launcher, [id, ...spoolArguments], {
  stdio: ["pipe", "pipe", "pipe"],
});

const collect = (stream: NodeJS.ReadableStream): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });

child.stdin.end(frame);
const [stdout, stderr, code] = await Promise.all([
  collect(child.stdout),
  collect(child.stderr),
  new Promise<number>((resolve) =>
    child.on("close", (status) => resolve(status ?? 1))
  ),
]);

await writeFile(`${outPrefix}-stdout.txt`, stdout);
await writeFile(`${outPrefix}-stderr.txt`, stderr);
console.error(`launcher exit: ${code}`);
process.exit(code);
