import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { glob } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveDockerHost } from "./docker-host.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = process.env.BAKERY_ROOT ?? join(here, "..", "..");
const workingDirectory = process.cwd();
const registerUrl = new URL("./register.mjs", import.meta.url).href;
const forgetTestContextUrl = new URL(
  "./forget-test-context.mjs",
  import.meta.url,
).href;
const dockerHost = resolveDockerHost(process.env);

function option(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found === undefined ? fallback : Number(found.slice(prefix.length));
}

const concurrency = option("concurrency", 3);
const fileTimeoutMs = option("file-timeout-ms", 1_200_000);
const idleMs = option("idle-ms", 400_000);
const testTimeoutMs = option("test-timeout-ms", 300_000);
function textOption(name) {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(
    prefix.length,
  );
}

const stopFile = textOption("stop-file");
const preload = textOption("preload");
const preloadImport = preload === undefined
  ? []
  : ["--import", pathToFileURL(resolvePath(workingDirectory, preload)).href];
const afterRed = textOption("after-red");
const showProgress = process.argv.includes("--progress");
const exposeGc = process.argv.includes("--expose-gc");
const patterns = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const ownCompileCache = process.argv.includes("--compile-cache") &&
    process.env.NODE_COMPILE_CACHE === undefined
  ? mkdtempSync(join(tmpdir(), "bakery-compile-cache-"))
  : undefined;

async function expand() {
  const files = [];
  for (const pattern of patterns) {
    for await (const match of glob(pattern, { cwd: workingDirectory })) {
      files.push(match);
    }
  }
  return [...new Set(files)].sort();
}

const runningGroups = new Set();

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function runFile(file) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--no-maglev",
        "--no-concurrent-sparkplug",
        "--experimental-transform-types",
        "--no-warnings",
        ...(exposeGc ? ["--expose-gc"] : []),
        "--import",
        registerUrl,
        "--import",
        forgetTestContextUrl,
        ...preloadImport,
        "--test",
        "--test-force-exit",
        `--test-timeout=${testTimeoutMs}`,
        "--test-reporter=spec",
        file,
      ],
      {
        cwd: workingDirectory,
        env: {
          ...process.env,
          ...(dockerHost === undefined ? {} : { DOCKER_HOST: dockerHost }),
          ...(ownCompileCache === undefined
            ? {}
            : { NODE_COMPILE_CACHE: ownCompileCache }),
          BAKERY_ROOT: root,
          NODE_TEST_CONTEXT: undefined,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let hung;
    let idleTimer;
    runningGroups.add(child.pid);
    const stop = (reason) => {
      hung = reason;
      signalGroup(child.pid, "SIGKILL");
    };
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => stop(`printed nothing for ${idleMs} ms`),
        idleMs,
      );
    };
    armIdle();
    const onData = (chunk) => {
      output += chunk;
      armIdle();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(
      () => stop(`ran longer than ${fileTimeoutMs} ms`),
      fileTimeoutMs,
    );
    child.on("close", (code) => {
      runningGroups.delete(child.pid);
      clearTimeout(timer);
      clearTimeout(idleTimer);
      resolve({ file, code, hung, output });
    });
  });
}

function count(output, name) {
  const found = [...output.matchAll(new RegExp(`^ℹ ${name} (\\d+)`, "gm"))];
  return found.length === 0 ? 0 : Number(found.at(-1)[1]);
}

const files = await expand();
const queue = [...files];
const totals = { tests: 0, pass: 0, fail: 0, skipped: 0 };
const failed = [];
const hungFiles = [];
const notStarted = [];
let resets = Promise.resolve();
let resetFailed = false;

function resetAfterRed(file) {
  resets = resets.then(
    () =>
      new Promise((resolve) => {
        const child = spawn(afterRed, { shell: true, stdio: "inherit" });
        child.on("error", () => {
          resetFailed = true;
          resolve();
        });
        child.on("exit", (code) => {
          resetFailed ||= code !== 0;
          process.stdout.write(`reset after ${file} exit ${code}\n`);
          resolve();
        });
      }),
  );
}

function stopRequested() {
  return stopFile !== undefined && existsSync(stopFile);
}

async function worker() {
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (stopRequested()) {
      notStarted.push(file, ...queue.splice(0));
      return;
    }
    await resets;
    const result = await runFile(file);
    if (showProgress) {
      process.stdout.write(
        `done ${file} exit ${result.code} tests ${
          count(result.output, "tests")
        }\n`,
      );
    }
    for (const key of Object.keys(totals)) {
      totals[key] += count(result.output, key);
    }
    for (const line of result.output.split("\n")) {
      if (line.includes("# SKIP")) {
        process.stdout.write(`skipped in ${result.file}: ${line.trim()}\n`);
      }
      if (line.trimStart().startsWith("::warning ")) {
        process.stdout.write(`${line.trimStart()}\n`);
      }
    }
    if (result.hung !== undefined) {
      hungFiles.push(result.file);
      process.stdout.write(
        `✖ ${result.file} did not exit: ${result.hung}\n${result.output}\n`,
      );
    } else if (result.code !== 0) {
      failed.push(result.file);
      process.stdout.write(`✖ ${result.file}\n${result.output}\n`);
    }
    if (afterRed !== undefined && result.code !== 0) {
      resetAfterRed(result.file);
    }
  }
}

let interruptedBy;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    interruptedBy ??= signal;
    notStarted.push(...queue.splice(0));
    for (const pid of runningGroups) signalGroup(pid, signal);
  });
}

await Promise.all(Array.from({ length: concurrency }, worker));
if (ownCompileCache !== undefined) {
  rmSync(ownCompileCache, { recursive: true, force: true });
}
process.stdout.write(
  `files ${files.length} | tests ${totals.tests} | pass ${totals.pass} | fail ${totals.fail} | skipped ${totals.skipped}\n`,
);
for (const file of failed) {
  process.stdout.write(
    `failed file: ${
      relative(workingDirectory, join(workingDirectory, file))
    }\n`,
  );
}
for (const file of hungFiles) {
  process.stdout.write(`hung file: ${file}\n`);
}
for (const file of notStarted.sort()) {
  process.stdout.write(`not started: ${file}\n`);
}
if (interruptedBy !== undefined) {
  process.exit(128 + constants.signals[interruptedBy]);
}
process.exit(
  files.length > 0 &&
    failed.length + hungFiles.length + notStarted.length === 0 &&
    !resetFailed
    ? 0
    : 1,
);
