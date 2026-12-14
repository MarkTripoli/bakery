import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { removeTreeSync } from "../../scripts/ci/temp-tree.ts";
import { resolveOnPath } from "../../scripts/node-test/spawn-allow.mjs";
import { commandOutput } from "../helpers/command-output.ts";

const repository = new URL("../../", import.meta.url).pathname;
const decoder = new TextDecoder();

function withLaneTools(path: string): string {
  const hasTool = (directory: string, tool: string) => {
    try {
      return statSync(join(directory, tool)).isFile();
    } catch {
      return false;
    }
  };
  return ["node", "deno"].reduce((current, tool) => {
    if (current.split(":").some((directory) => hasTool(directory, tool))) {
      return current;
    }
    const found = (process.env.PATH ?? "").split(":").find((directory) =>
      hasTool(directory, tool)
    );
    return found === undefined ? current : `${current}:${found}`;
  }, path);
}
const FIXTURE_PATH = withLaneTools("/usr/bin");

const DENO_METHODS = ["output", "outputSync", "spawn"];
const NODE_METHODS = ["node-spawn", "node-spawnSync", "node-execFileSync"];
const EVERY_METHOD = [...DENO_METHODS, ...NODE_METHODS];

const FIXTURE = `
import childProcess from "node:child_process";
const [mode, shadow, method] = Deno.args;
if (mode.startsWith("shadow")) {
  Deno.env.set("PATH", shadow + ":" + Deno.env.get("PATH"));
}
const program = mode === "missing-absolute"
  ? "/nonexistent/kill"
  : mode.endsWith("ungranted")
  ? "ls"
  : "git";
const args = [mode.endsWith("ungranted") ? "/" : "--version"];
const quiet = { stdio: "ignore" } as const;
const awaitExit = (child: childProcess.ChildProcess) =>
  new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
const command = new Deno.Command(program, {
  args,
  stdout: "null",
  stderr: "null",
});
try {
  if (method === "outputSync") command.outputSync();
  else if (method === "spawn") await command.spawn().status;
  else if (method === "node-spawn") {
    await awaitExit(childProcess.spawn(program, args, quiet));
  } else if (method === "node-spawnSync") {
    const result = childProcess.spawnSync(program, args, quiet);
    if (result.error !== undefined) throw result.error;
  } else if (method === "node-execFileSync") {
    childProcess.execFileSync(program, args, quiet);
  } else await command.output();
  console.log("spawned");
} catch (error) {
  console.log("caught " + (error as Error).name);
}
`;

async function withFixture(
  body: (
    run: (
      mode: string,
      method?: string,
    ) => Promise<{ out: string; err: string }>,
  ) => Promise<void>,
): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), "spr-"));
  try {
    const bin = join(base, "shadow-bin");
    await mkdir(bin);
    const link = await commandOutput("bash", {
      args: ["-c", 'ln -s /usr/bin/git "$1"', "bash", join(bin, "git")],
    });
    assertEquals(link.code, 0, "a git beside the real one could not be made");
    const fixture = join(base, "fixture.ts");
    await writeFile(fixture, FIXTURE);
    await body(async (mode, method = "output") => {
      const result = await commandOutput(process.execPath, {
        args: [
          "--experimental-transform-types",
          "--no-warnings",
          "--import",
          join(repository, "scripts/node-test/register.mjs"),
          "--import",
          join(repository, "tests/helpers/temp-cleanup-preload.ts"),
          fixture,
          mode,
          bin,
          method,
        ],
        env: {
          PATH: FIXTURE_PATH,
          BAKERY_TEST_STARTUP_PATH: FIXTURE_PATH,
          BAKERY_TEST_ALLOW_RUN: "git,/usr/bin/git",
        },
        cwd: repository,
      });
      assertEquals(result.code, 0, decoder.decode(result.stderr).slice(-1500));
      return {
        out: decoder.decode(result.stdout).trim(),
        err: decoder.decode(result.stderr),
      };
    });
  } finally {
    removeTreeSync(base);
  }
}

test("a PATH that changes after the start still spawns a granted bare git and prints nothing", async () => {
  await withFixture(async (run) => {
    for (const method of EVERY_METHOD) {
      const { out, err } = await run("shadow", method);
      assertEquals(out, "spawned", method);
      assert(!err.includes("[bakery-test]"), `unexpected report:\n${err}`);
    }
  });
});

test("every way of spawning reports a refusal and throws the original error", async () => {
  await withFixture(async (run) => {
    for (const method of EVERY_METHOD) {
      const { out, err } = await run("ungranted", method);
      assertEquals(out, "caught NotCapable", method);
      assertStringIncludes(err, "[bakery-test] spawn refused (#229)", method);
    }
  });
});

test("a refusal after a PATH change names the file and line that changed it", async () => {
  await withFixture(async (run) => {
    const { out, err } = await run("shadow-ungranted");
    assertEquals(out, "caught NotCapable");
    assertStringIncludes(err, "PATH changed since start: YES");
    assertStringIncludes(err, "PATH changes in this process: 1");
    assert(/set by \S*fixture\.ts:\d+/.test(err), err);
    assert(!err.includes("is refused"), err);
    assertStringIncludes(err, `, node ${process.version}, cwd`);
    assert(!err.includes("deno 2"), err);
  });
});

test("a path that is not on disk fails as missing and prints nothing", async () => {
  await withFixture(async (run) => {
    for (const method of DENO_METHODS) {
      const { out, err } = await run("missing-absolute", method);
      assertEquals(out, "caught NotFound", method);
      assert(!err.includes("[bakery-test]"), `unexpected report:\n${err}`);
    }
  });
});

test("the preload hears refusals from the Node spawn path and leaves Deno.Command alone", async () => {
  const preload = await readFile(
    join(repository, "tests/helpers/temp-cleanup-preload.ts"),
    "utf8",
  );
  assert(!preload.includes("Deno.Command"), "the preload patches Deno.Command");
  assertStringIncludes(preload, "onSpawnRefusal(reportRefusedSpawn)");
});

test("a git the PATH never changed under spawns as before and prints nothing", async () => {
  await withFixture(async (run) => {
    const { out, err } = await run("plain");
    assertEquals(out, "spawned");
    assert(!err.includes("[bakery-test]"), `unexpected report:\n${err}`);
  });
});

test("a program the grant never named is reported too, and the PATH is said not to have changed", async () => {
  await withFixture(async (run) => {
    const { out, err } = await run("ungranted");
    assertEquals(out, "caught NotCapable");
    assertStringIncludes(err, "[bakery-test] spawn refused (#229)");
    assertStringIncludes(err, "program:                 ls");
    assertStringIncludes(err, "PATH changed since start: no");
  });
});

test("the lane runner hands the test process its startup PATH and its --allow-run grant", async () => {
  const node = resolveOnPath("node", process.env.PATH ?? "") ?? "node";
  const marker = withLaneTools(
    `${dirname(node)}:/usr/bin:/bin:/bakery-lane-probe-marker`,
  );
  const run = await commandOutput("node", {
    args: [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "scripts/run-tests.ts",
      "unit",
      "tests/unit/lane-spawn-diagnostic-env_test.ts",
    ],
    env: {
      PATH: marker,
      BAKERY_TEST_LANE_PROBE: "1",
      BAKERY_TEST_EXPECT_PATH: marker,
    },
    cwd: repository,
  });
  const text = decoder.decode(run.stdout) + decoder.decode(run.stderr);
  assertEquals(run.code, 0, `the lane failed:\n${text.slice(-1500)}`);
  assertStringIncludes(text, "tests 1 | pass 1 | fail 0 | skipped 0");
});
