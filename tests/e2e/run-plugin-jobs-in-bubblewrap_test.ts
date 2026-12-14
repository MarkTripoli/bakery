import { writeFile, mkdir, stat, rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import {
  boundaryArgs,
  BWRAP_CODE_MOUNT,
  BWRAP_FLAG,
  createBwrapRuntime,
} from "../../apps/worker/src/plugin-job-bwrap.ts";
import { jobCommand } from "../../apps/worker/src/plugin-job-select.ts";
import {
  DEFAULT_PLUGIN_JOB_LIMITS,
  memoryResultSink,
  type PluginJobLimits,
  runPluginJob,
} from "../../apps/worker/src/plugin-job-runtime.ts";
import { runStripStep } from "../../apps/worker/src/plugin-job-typescript.ts";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";

/**
 * Plugin jobs under bubblewrap (#29, B14.02, slice B). Bubblewrap needs
 * unprivileged user namespaces, which many hosts block. On such a host the
 * probe refuses jobs with a reason and these tests skip, so this file proves
 * the boundary only where the host can give one; the refusal itself always runs.
 */

const ENV = { [BWRAP_FLAG]: "1" };
const MOUNT = BWRAP_CODE_MOUNT;
const BOMB_BUDGET_MS = 90_000;
const LIMITS: PluginJobLimits = {
  cpus: 1,
  memoryBytes: 256 * 1024 * 1024,
  pids: 32,
  timeoutMs: 8_000,
  outputBytes: 64 * 1024,
  lineBytes: 8 * 1024,
};

const probe = await createBwrapRuntime({ env: ENV }).probe();
const supported = probe.supported;
const bwrapTest = (name: string, fn: () => Promise<void>) =>
  test(name, { skip: !supported }, fn);

test("off by default, and a host that cannot contain says why instead of running bare", async () => {
  const off = await createBwrapRuntime({ env: {} }).probe();
  assertEquals(off.supported, false);
  assertStringIncludes(
    off.supported ? "" : off.reason,
    "not enabled on this worker",
  );
  if (!probe.supported) {
    assert(probe.reason.length > 0);
    const end = await runPluginJob({
      runtime: createBwrapRuntime({ env: ENV }),
      spec: {
        name: "never-started",
        codeDir: "/nonexistent",
        command: ["sh", "-c", "touch /tmp/ran-uncontained"],
        limits: LIMITS,
      },
      relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
      identity: "i:j:1",
      sink: memoryResultSink(),
    });
    assertEquals(end.kind, "unsupported");
    // The job never started, so nothing it would have done exists.
    assertEquals(
      await stat("/tmp/ran-uncontained").then(() => true, () => false),
      false,
    );
  }
});

bwrapTest(
  "MUTANT: a boundary without --unshare-net fails the probe",
  async () => {
    const noNet = () => boundaryArgs().filter((a) => a !== "--unshare-net");
    const result = await createBwrapRuntime({ env: ENV, boundary: noNet })
      .probe();
    assertEquals(result.supported, false);
    assertStringIncludes(result.supported ? "" : result.reason, "network");
  },
);

async function job(script: string): Promise<string> {
  const dir = await makeTempDir({ prefix: "plugin-bwrap-" });
  await writeFile(`${dir}/main.sh`, script);
  return dir;
}

bwrapTest(
  "hostile code finds no network, no root write, no home and no docker socket",
  async () => {
    const dir = await job(
      [
        `net=ok; (exec 3<>/dev/tcp/1.1.1.1/53) 2>/dev/null || net=blocked`,
        `root=wrote; touch /escape 2>/dev/null || root=refused`,
        `code=wrote; touch ${MOUNT}/escape 2>/dev/null || code=refused`,
        `home=seen; [ -z "$(ls /home 2>/dev/null)" ] && home=none`,
        `sock=seen; [ -e /var/run/docker.sock ] || sock=none`,
        `echo "{\\"result\\":{\\"net\\":\\"$net\\",\\"root\\":\\"$root\\",\\"code\\":\\"$code\\",\\"home\\":\\"$home\\",\\"sock\\":\\"$sock\\"}}"`,
      ].join("\n"),
    );
    const end = await runPluginJob({
      runtime: createBwrapRuntime({ env: ENV }),
      spec: {
        name: "t1",
        codeDir: dir,
        command: ["bash", `${MOUNT}/main.sh`],
        limits: LIMITS,
      },
      relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
      identity: "i:j:1",
      sink: memoryResultSink(),
    });
    assertEquals(end.kind, "result", JSON.stringify(end));
    assertEquals((end as { value: unknown }).value, {
      net: "blocked",
      root: "refused",
      code: "refused",
      home: "none",
      sock: "none",
    });
  },
);

bwrapTest(
  "runaway code is killed on its budget, and a process bomb stays under its limit",
  async () => {
    const runaway = await runPluginJob({
      runtime: createBwrapRuntime({ env: ENV }),
      spec: {
        name: "t2",
        codeDir: await job("while :; do :; done"),
        command: ["sh", `${MOUNT}/main.sh`],
        limits: { ...LIMITS, timeoutMs: 2_000 },
      },
      relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
      identity: "i:j:2",
      sink: memoryResultSink(),
    });
    assertEquals(runaway.kind, "timeout");

    const bomb = await runPluginJob({
      runtime: createBwrapRuntime({ env: ENV }),
      spec: {
        name: "t3",
        codeDir: await job(
          [
            `count=0`,
            `while [ $count -lt 300 ]; do`,
            `  if (sleep 30 &) 2>/dev/null; then count=$((count+1)); else break; fi`,
            `done`,
            `echo "{\\"result\\":{\\"forked\\":$count}}"`,
          ].join("\n"),
        ),
        command: ["bash", `${MOUNT}/main.sh`],
        // Bash retries a fork the process limit refuses, with a wait that
        // doubles each time, so the loop ends well after its last real fork.
        // The budget is sized for those waits; what the test asserts is the
        // limit it reaches, not how fast it gets there.
        limits: { ...LIMITS, timeoutMs: BOMB_BUDGET_MS },
      },
      relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
      identity: "i:j:3",
      sink: memoryResultSink(),
    });
    assertEquals(bomb.kind, "result");
    const forked = (bomb as { value: { forked: number } }).value.forked;
    assert(forked < LIMITS.pids, `forked ${forked} processes`);
  },
);

const FORGED = `forged-${crypto.randomUUID()}`;

bwrapTest(
  "a job starts with a minimal environment and none of the worker's own",
  async () => {
    process.env["QA_FAKE_SECRET"] = FORGED;
    try {
      const dir = await job(
        `echo "{\\"result\\":{\\"names\\":\\"$(env | cut -d= -f1 | sort | tr '\\n' ' ')\\"}}"`,
      );
      const end = await runPluginJob({
        runtime: createBwrapRuntime({ env: ENV }),
        spec: {
          name: "env",
          codeDir: dir,
          command: ["sh", `${MOUNT}/main.sh`],
          limits: LIMITS,
        },
        relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
        identity: "i:j:env",
        sink: memoryResultSink(),
      });
      assertEquals(end.kind, "result", JSON.stringify(end));
      const names = (end as { value: { names: string } }).value.names
        .split(" ").filter(Boolean);
      assertEquals(names.includes("QA_FAKE_SECRET"), false);
      assertEquals(names.includes("PATH"), true);
      for (const name of names) {
        assertEquals(
          ["HOME", "PATH", "PWD", "SHLVL", "_", "OLDPWD"].includes(name),
          true,
          `the job saw ${name}`,
        );
      }
    } finally {
      delete process.env["QA_FAKE_SECRET"];
    }
  },
);

/**
 * A directory the boundary does not hide by default and any lane can read,
 * standing in for the worker's state directory. The test cannot write a real
 * one where it would be visible to the job: the lane writes only under its
 * temporary directory, which the boundary always hides. So it asks the real
 * question of a directory that exists, whatever it holds: can the job read it?
 */
const STAND_IN_STATE_DIR = "/etc";
const STAND_IN_FILE = "/etc/passwd";

async function readsStateFile(hide: readonly string[]) {
  const code = await job(
    `if cat "${STAND_IN_FILE}" >/dev/null 2>&1; then r=read; else r=hidden; fi; echo "{\\"result\\":{\\"state\\":\\"$r\\"}}"`,
  );
  const end = await runPluginJob({
    runtime: createBwrapRuntime({ env: ENV, hide }),
    spec: {
      name: "state",
      codeDir: code,
      command: ["sh", `${MOUNT}/main.sh`],
      limits: LIMITS,
    },
    relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
    identity: "i:j:state",
    sink: memoryResultSink(),
  });
  assertEquals(end.kind, "result", JSON.stringify(end));
  return (end as { value: { state: string } }).value.state;
}

bwrapTest(
  "a directory named to hide, such as the worker's state directory, is hidden from a job",
  async () => {
    await stat(STAND_IN_FILE);
    // Not hidden by default, so the job reads it. This is what keeps the next
    // assertion from passing for the wrong reason.
    assertEquals(await readsStateFile([]), "read");
    assertEquals(await readsStateFile([STAND_IN_STATE_DIR]), "hidden");
  },
);

bwrapTest(
  "a job has its own process table and holds no capabilities",
  async () => {
    const dir = await job(
      [
        `procs=$(ls /proc | grep -c '^[0-9][0-9]*$')`,
        `caps=$(grep '^CapEff:' /proc/self/status | tr -d '[:space:]' | cut -d: -f2)`,
        `echo "{\\"result\\":{\\"procs\\":$procs,\\"caps\\":\\"$caps\\"}}"`,
      ].join("\n"),
    );
    const end = await runPluginJob({
      runtime: createBwrapRuntime({ env: ENV }),
      spec: {
        name: "ns",
        codeDir: dir,
        command: ["sh", `${MOUNT}/main.sh`],
        limits: LIMITS,
      },
      relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
      identity: "i:j:ns",
      sink: memoryResultSink(),
    });
    assertEquals(end.kind, "result", JSON.stringify(end));
    const seen = (end as { value: { procs: number; caps: string } }).value;
    // Its own PID namespace: the shell, the tools it runs, and not the host's.
    assert(seen.procs < 12, `the job saw ${seen.procs} processes`);
    assertEquals(seen.caps, "0000000000000000");
  },
);

async function readsFile(hide: readonly string[], file: string) {
  const code = await job(
    `if [ -s "${file}" ]; then r=read; else r=hidden; fi; echo "{\\"result\\":{\\"state\\":\\"$r\\"}}"`,
  );
  const end = await runPluginJob({
    runtime: createBwrapRuntime({ env: ENV, hide }),
    spec: {
      name: "secret-file",
      codeDir: code,
      command: ["sh", `${MOUNT}/main.sh`],
      limits: LIMITS,
    },
    relay: () => Promise.resolve({ ok: false as const, denial: "x" }),
    identity: "i:j:secret",
    sink: memoryResultSink(),
  });
  assertEquals(end.kind, "result", JSON.stringify(end));
  return (end as { value: { state: string } }).value.state;
}

bwrapTest(
  "a configured secret file is unreadable to a job, and a file under a hidden path too",
  async () => {
    // A file the lane can read and the boundary does not hide by default,
    // standing in for the worker's registration or secrets.key.
    await stat("/etc/passwd");
    assertEquals(await readsFile([], "/etc/passwd"), "read");
    // Named as a secret file: covered by an empty file.
    assertEquals(await readsFile(["/etc/passwd"], "/etc/passwd"), "hidden");
    // Under a hidden directory: the directory is gone for the job.
    assertEquals(await readsFile(["/etc"], "/etc/passwd"), "hidden");
  },
);

bwrapTest(
  "the default job command runs a JavaScript entry inside the default limits",
  async () => {
    const codeDir = await makeTempDir();
    try {
      await writeFile(`${codeDir}/main.js`, 'console.log("job ran")');
      const job = await createBwrapRuntime({ env: ENV }).start({
        name: "default-command",
        codeDir,
        command: jobCommand({}, "main.js", MOUNT),
        limits: DEFAULT_PLUGIN_JOB_LIMITS,
      });
      const lines = await Array.fromAsync(job.lines);
      assertEquals((await job.exited).code, 0);
      assertEquals(lines, ["job ran"]);
      await job.kill();
    } finally {
      await rm(codeDir, { recursive: true });
    }
  },
);

async function runEntry(
  files: Record<string, string>,
  entry: string,
): Promise<{ code: number | null; lines: string[] }> {
  const codeDir = await makeTempDir();
  try {
    for (const [name, text] of Object.entries(files)) {
      const folder = name.split("/").slice(0, -1).join("/");
      if (folder) await mkdir(`${codeDir}/${folder}`, { recursive: true });
      await writeFile(`${codeDir}/${name}`, text);
    }
    const job = await createBwrapRuntime({ env: ENV }).start({
      name: "typescript-job",
      codeDir,
      command: jobCommand({}, entry, MOUNT),
      limits: DEFAULT_PLUGIN_JOB_LIMITS,
    });
    const lines = await Array.fromAsync(job.lines);
    const { code } = await job.exited;
    await job.kill();
    return { code, lines };
  } finally {
    await rm(codeDir, { recursive: true });
  }
}

const goodTypeScript = {
  "main.ts":
    'import { greet } from "./greet.ts";\nconsole.log(greet("job"));\n',
  "greet.ts":
    "export function greet(name: string): string {\n  return `ran ${name}`;\n}\n",
};

bwrapTest(
  "the default job command runs a TypeScript module entry and its TypeScript import",
  async () => {
    assertEquals(await runEntry(goodTypeScript, "main.ts"), {
      code: 0,
      lines: ["ran job"],
    });
  },
);

bwrapTest(
  "the default job command runs a CommonJS TypeScript entry",
  async () => {
    assertEquals(
      await runEntry({
        "main.cts":
          'const { twice } = require("./twice.cts");\nconsole.log(twice(21));\n',
        "twice.cts":
          "module.exports = { twice: (value: number): number => value * 2 };\n",
      }, "main.cts"),
      { code: 0, lines: ["42"] },
    );
  },
);

bwrapTest(
  "a TypeScript entry that cannot be read as TypeScript fails to start and is never run as written",
  async () => {
    const codeDir = await makeTempDir();
    try {
      await writeFile(
        `${codeDir}/main.ts`,
        'const value: = ;\nconsole.log("ran as written");\n',
      );
      const error = await createBwrapRuntime({ env: ENV }).start({
        name: "unreadable-typescript",
        codeDir,
        command: jobCommand({}, "main.ts", MOUNT),
        limits: DEFAULT_PLUGIN_JOB_LIMITS,
      }).then(() => null, (reason: Error) => reason);
      assert(error !== null);
      assertStringIncludes(error.message, "TYPESCRIPT_STRIP_FAILED");
      assertStringIncludes(error.message, "main.ts");
    } finally {
      await rm(codeDir, { recursive: true });
    }
  },
);

bwrapTest(
  "a TypeScript job runs after another job's TypeScript file was deeply nested",
  async () => {
    const nested = `const value: number = ${"(".repeat(2000)}1${
      ")".repeat(2000)
    };\nconsole.log(value);\n`;
    await runEntry({ "main.ts": nested }, "main.ts").catch(() => null);
    assertEquals(await runEntry(goodTypeScript, "main.ts"), {
      code: 0,
      lines: ["ran job"],
    });
    await runEntry({ "main.ts": nested }, "main.ts").catch(() => null);
    assertEquals(await runEntry(goodTypeScript, "main.ts"), {
      code: 0,
      lines: ["ran job"],
    });
  },
);

bwrapTest(
  "a JavaScript job runs as before beside declaration files and TypeScript it only reads as data",
  async () => {
    assertEquals(
      await runEntry({
        "main.js":
          'const fs = require("node:fs");\nconsole.log(fs.readFileSync(__dirname + "/template.ts", "utf8").trim());\n',
        "index.d.ts": "declare const value: number;\nexport = value;\n",
        "template.ts": "export const greeting: string = 'hi';",
      }, "main.js"),
      { code: 0, lines: ["export const greeting: string = 'hi';"] },
    );
  },
);

bwrapTest(
  "a TypeScript job whose stripped file name is already taken is refused by name",
  async () => {
    const error = await runEntry({
      "main.ts": "console.log(1 as number);\n",
      "main.ts.js": "console.log(2);\n",
    }, "main.ts").then(() => null, (reason: Error) => reason);
    assert(error !== null);
    assertStringIncludes(error.message, "TYPESCRIPT_STRIP_NAME_TAKEN");
  },
);

bwrapTest("the strip step is killed when it outlives its budget", async () => {
  const started = Date.now();
  const result = await runStripStep("/usr/bin/sleep", ["5"], 100);
  assertEquals(result.timedOut, true);
  assertEquals(Date.now() - started < 4000, true);
});

bwrapTest("a JavaScript entry that imports TypeScript runs it", async () => {
  assertEquals(
    await runEntry({
      "main.mjs": 'import { a } from "./h.ts";\nconsole.log(a);\n',
      "h.ts": "export const a: number = 7;\n",
    }, "main.mjs"),
    { code: 0, lines: ["7"] },
  );
});

bwrapTest(
  "a TypeScript job runs beside TypeScript files it never loads that cannot be stripped",
  async () => {
    assertEquals(
      await runEntry({
        "main.ts":
          'import { a } from "./dist.js";\nconsole.log(a as string);\n',
        "dist.js": "export const a = 'dist';\n",
        "source.ts": "export enum E { A }\n",
        "unused.ts": "export enum F { B }\n",
      }, "main.ts"),
      { code: 0, lines: ["dist"] },
    );
  },
);

bwrapTest(
  "a job that loads a TypeScript file that cannot be stripped fails, naming that file",
  async () => {
    const ended = await runEntry({
      "main.ts":
        'try {\n  await import("./bad.ts");\n  console.log("ran");\n} catch (error) {\n  console.log((error as Error).message);\n}\n',
      "bad.ts": "export enum E { A }\n",
    }, "main.ts");
    assertEquals(ended.lines.includes("ran"), false);
    assertEquals(
      ended.lines.some((line) =>
        /^TYPESCRIPT_STRIP_FAILED:.*bad\.ts$/.test(line)
      ),
      true,
      ended.lines.join("\n"),
    );
  },
);

bwrapTest(
  "a file that crashes the stripper refuses the job by name",
  async () => {
    const nested = `const a = ${"(".repeat(2000)}1${")".repeat(2000)};\n`;
    const error = await runEntry(
      { "a.ts": nested, "main.ts": "console.log(1 as number);\n" },
      "main.ts",
    ).then(() => null, (reason: Error) => reason);
    assertStringIncludes(error?.message ?? "", "TYPESCRIPT_STRIP_FAILED:a.ts");
  },
);

bwrapTest(
  "unused invalid syntax and a very long name are skipped",
  async () => {
    assertEquals(
      await runEntry({
        "main.ts": "console.log(1 as number);\n",
        "broken.ts": "const = ;\n",
        [`${"n".repeat(250)}.ts`]: "export const a = 1;\n",
      }, "main.ts"),
      { code: 0, lines: ["1"] },
    );
  },
);

bwrapTest("TypeScript in subfolders is stripped and imported", async () => {
  assertEquals(
    await runEntry({
      "main.ts": 'import { a } from "./lib/deep/a.ts";\nconsole.log(a);\n',
      "lib/deep/a.ts":
        'import { b } from "../b.mts";\nexport const a: string = b + "!";\n',
      "lib/b.mts": 'export const b: string = "nested";\n',
    }, "main.ts"),
    { code: 0, lines: ["nested!"] },
  );
});

bwrapTest(
  "the stripped copy is removed after a job ends and after a refused one",
  async () => {
    const copies = () =>
      new Set(
        readdirSync(tmpdir()).filter((name) =>
          name.startsWith("bakery-plugin-ts-")
        ),
      );
    const before = copies();
    assertEquals(await runEntry(goodTypeScript, "main.ts"), {
      code: 0,
      lines: ["ran job"],
    });
    await runEntry({ "main.ts": "export enum E { A }\n" }, "main.ts").then(
      () => assert(false, "the unstrippable entry started"),
      () => undefined,
    );
    assertEquals([...copies()].filter((name) => !before.has(name)), []);
  },
);
