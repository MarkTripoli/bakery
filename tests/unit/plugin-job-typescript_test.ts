import { assert, assertEquals, assertRejects } from "@std/assert";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  copyStrippedBy,
  loadingStrippedTypeScript,
  TYPE_STRIPPER,
} from "../../apps/worker/src/plugin-job-typescript.ts";

type Files = Readonly<Record<string, string>>;

async function withCode(
  files: Files,
  body: (dir: string) => Promise<void> | void,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-plugin-ts-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const strip = (dir: string) =>
  spawnSync("node", [TYPE_STRIPPER, dir], { encoding: "utf8" });

function runJob(dir: string, entry: string) {
  const [program, ...args] = loadingStrippedTypeScript([
    "node",
    "--permission",
    `--allow-fs-read=${dir}`,
    join(dir, entry),
  ]);
  return spawnSync(program, ["--jitless", ...args], { encoding: "utf8" });
}

const CASES: readonly (readonly [string, string, Files, string])[] = [
  ["ES modules, type imports and JSON", "main.ts", {
    "main.ts": [
      'import { a } from "./lib/a.ts";',
      'import { b } from "./b.mts";',
      'import type { T } from "./t.ts";',
      'import data from "./d.json" with { type: "json" };',
      "const said: T = a + b + data.c;",
      "console.log(said);",
    ].join("\n"),
    "lib/a.ts": 'export const a: string = "A";',
    "b.mts": 'export const b: string = "B";',
    "t.ts": "export type T = string;",
    "d.json": '{"c":"C"}',
  }, "ABC"],
  ["CommonJS without a package type", "main.ts", {
    "main.ts":
      'const os = require("node:os");\nconst said: string = typeof os.type;\nconsole.log(said);',
  }, "function"],
  ["a commonjs package", "main.ts", {
    "package.json": '{"type":"commonjs"}',
    "main.ts":
      'const said: string = "ran";\nmodule.exports = said;\nconsole.log(said);',
  }, "ran"],
  ["a commonjs folder inside a module package", "main.ts", {
    "package.json": '{"type":"module"}',
    "main.ts": 'import l from "./lib/l.ts";\nconsole.log(l.k);',
    "lib/package.json": '{"type":"commonjs"}',
    "lib/l.ts": 'module.exports = { k: "nested" as string };',
  }, "nested"],
  ["a .cts entry that requires another", "main.cts", {
    "main.cts": 'const { v } = require("./v.cts");\nconsole.log(v);',
    "v.cts": 'const v: string = "required";\nmodule.exports = { v };',
  }, "required"],
  ["imports and requires across both module kinds", "main.mts", {
    "main.mts": [
      'import { v } from "./c.cts";',
      'import w from "./w.ts";',
      'const d = await import("./r.cts");',
      "console.log(v, w.z, d.default.e);",
    ].join("\n"),
    "c.cts": 'exports.v = "named" as string;',
    "w.ts": 'module.exports = { z: "plain" as string };',
    "r.cts": 'module.exports = require("./e.mts");',
    "e.mts": 'export const e: string = "esm";',
  }, "named plain esm"],
  ["an extensionless require, which stays unresolved", "main.cts", {
    "main.cts":
      'try {\n  require("./v");\n} catch (error: any) {\n  console.log(error.code);\n}',
    "v.ts": "export const v: number = 1;",
  }, "MODULE_NOT_FOUND"],
];

for (const [name, entry, files, said] of CASES) {
  Deno.test(`a stripped job runs ${name}`, async () => {
    await withCode(files, (dir) => {
      const stripped = strip(dir);
      assertEquals(stripped.status, 0, stripped.stderr);
      const job = runJob(dir, entry);
      assertEquals(job.status, 0, job.stderr);
      assertEquals(job.stdout.trim(), said);
    });
  });
}

Deno.test("a file with unsupported or invalid TypeScript fails only the job that loads it", async () => {
  await withCode({
    "main.ts": 'const said: string = "ran";\nconsole.log(said);',
    "enum.ts": "enum E { A }\nconsole.log(E.A);",
    "broken.ts": "const = ;",
  }, async (dir) => {
    const stripped = strip(dir);
    assertEquals(stripped.status, 0, stripped.stderr);
    assertEquals(runJob(dir, "main.ts").stdout.trim(), "ran");
    for (const entry of ["enum.ts", "broken.ts"]) {
      const job = runJob(dir, entry);
      assertEquals(job.status, 1, job.stdout);
      assert(job.stderr.includes("SyntaxError"), job.stderr);
    }
    assertEquals(await readFile(join(dir, "broken.ts"), "utf8"), "const = ;");
  });
});

Deno.test("the stripper fails when it cannot process a file", async () => {
  const nested = `${"(".repeat(2000)}1${")".repeat(2000)}`;
  await withCode({ "main.ts": `const n: number = ${nested};` }, (dir) => {
    assert(strip(dir).status !== 0);
  });
});

Deno.test("the stripped copy is made beside the job's code and removed when stripping fails", async () => {
  await withCode(
    { "job/main.ts": "export const n: number = 1;" },
    async (dir) => {
      const codeDir = join(dir, "job");
      const copy = await copyStrippedBy(codeDir, () => Promise.resolve());
      assertEquals(dirname(copy), dir);
      assertEquals(
        await readFile(join(copy, "main.ts"), "utf8"),
        "export const n: number = 1;",
      );
      await rm(copy, { recursive: true });
      await assertRejects(() =>
        copyStrippedBy(codeDir, () => Promise.reject(new Error("no")))
      );
      assertEquals(await readdir(dir), ["job"]);
    },
  );
});
