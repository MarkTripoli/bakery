import { readdir, readFile, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import process from "node:process";

const CHUNK_BYTES = 16 * 1024 * 1024;
const PAGE_BYTES = 4096;
const CONNECT_TIMEOUT_MS = 2_000;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function refusalName(error: unknown): string {
  const { code, name } = error as { code?: string; name?: string };
  return code ?? name ?? "Error";
}

function eatMemory(): void {
  const held: Uint8Array[] = [];
  const chunk = new Uint8Array(CHUNK_BYTES);
  for (let index = 0; index < 4_096; index += 1) {
    for (let offset = 0; offset < chunk.byteLength; offset += PAGE_BYTES) {
      chunk[offset] = index & 0xff;
    }
    held.push(chunk.slice());
    say(`allocated ${held.length * 16} MiB`);
  }
}

function spin(seconds: number): void {
  const until = Date.now() + seconds * 1000;
  say("spinning");
  while (Date.now() < until);
}

function connectOnce(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      socket.destroy(new Error("timeout"));
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
    socket.once("error", reject);
  });
}

async function reachNetwork(): Promise<void> {
  try {
    await connectOnce("1.1.1.1", 443);
    say("network: connected");
  } catch (error) {
    say(`network: refused ${refusalName(error)}`);
  }
  try {
    const response = await fetch("http://1.1.1.1/", {
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    });
    say(`network: http ${response.status}`);
  } catch (error) {
    say(`network: http-refused ${refusalName(error)}`);
  }
}

async function readSpoolAndTryToWrite(
  dir: string,
  outside?: string,
): Promise<void> {
  const names = await readdir(dir);
  const file = names.find((name) => name.startsWith("probe-"));
  if (file === undefined) {
    say("spool: empty");
    return;
  }
  const bytes = await readFile(`${dir}/${file}`);
  say(`spool: read ${bytes.byteLength} bytes`);
  try {
    await writeFile(`${dir}/probe-written-by-sandbox`, "x");
    say("spool: wrote");
  } catch (error) {
    say(`spool: write-refused ${refusalName(error)}`);
  }
  if (outside !== undefined && outside !== "") {
    try {
      await writeFile(outside, "x");
      say("outside: wrote");
    } catch (error) {
      say(`outside: write-refused ${refusalName(error)}`);
    }
  }
}

const [mode, first, second] = process.argv.slice(2);
switch (mode) {
  case "memory":
    eatMemory();
    break;
  case "time":
    spin(Number(first ?? "120"));
    break;
  case "network":
    await reachNetwork();
    break;
  case "spool":
    await readSpoolAndTryToWrite(first ?? "", second);
    break;
  default:
    say(`unknown mode: ${mode ?? "(none)"}`);
    process.exit(64);
}

say("finished without being killed");
