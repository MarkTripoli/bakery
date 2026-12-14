import { test } from "node:test";
import process from "node:process";
import { mkdir, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import { removeTreeSync } from "../../scripts/ci/temp-tree.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { nodeScriptArgs } from "../helpers/node-child.ts";
import { makeTempDir } from "../helpers/temp.ts";

// #229: the bounded coding-harness fixture calls `git` through
// `tests/helpers/harness.ts`. A bare `git` resolves against the PATH of the
// moment, while the lane's grant named it as it resolved at startup, so a PATH
// that changes mid-run refuses the spawn (#304 reproduces that refusal). These
// run the real thing in a subprocess with the unit lane's exact grant, and fail
// if harness.gitText ever goes back to a bare name.

const repository = new URL("../../", import.meta.url).pathname;
const decoder = new TextDecoder();

const FIXTURE = `
import { gitText } from "${join(repository, "tests/helpers/harness.ts")}";
import process from "node:process";
const [mode, shadow] = process.argv.slice(2);
if (mode === "shadow") process.env.PATH = shadow + ":" + process.env.PATH;
try {
  const version = await gitText("${repository}", ["--version"]);
  console.log("ok " + version);
} catch (error) {
  console.log("caught " + (error as Error).name);
}
`;

function withNode(path: string): string {
  const hasNode = (directory: string) => {
    try {
      return statSync(join(directory, "node")).isFile;
    } catch {
      return false;
    }
  };
  if (path.split(":").some(hasNode)) return path;
  const found = (process.env.PATH ?? "").split(":").find(hasNode);
  return found === undefined ? path : `${path}:${found}`;
}

const FIXTURE_PATH = withNode("/usr/bin");

async function withFixture(
  body: (
    run: (mode: string) => Promise<{ out: string; err: string }>,
  ) => Promise<void>,
): Promise<void> {
  const base = await makeTempDir({ prefix: "harness-git-" });
  try {
    const shadow = join(base, "shadow-bin");
    await mkdir(shadow);
    const link = await commandOutput("bash", {
      args: ["-c", 'ln -s /usr/bin/git "$1"', "bash", join(shadow, "git")],
    });
    assertEquals(link.code, 0, "a git beside the real one could not be made");
    const fixture = join(base, "fixture.ts");
    await writeFile(fixture, FIXTURE);
    await body(async (mode) => {
      const result = await commandOutput(process.execPath, {
        args: [
          ...nodeScriptArgs(),
          "--import",
          join(repository, "tests/helpers/temp-cleanup-preload.ts"),
          fixture,
          mode,
          shadow,
        ],
        env: {
          PATH: FIXTURE_PATH,
          BAKERY_TEST_STARTUP_PATH: FIXTURE_PATH,
          BAKERY_TEST_ALLOW_RUN: "git,/usr/bin/git",
          BAKERY_ROOT: repository,
        },
        clearEnv: true,
        cwd: repository,
      });
      return {
        out: decoder.decode(result.stdout).trim(),
        err: decoder.decode(result.stderr),
      };
    });
  } finally {
    removeTreeSync(base);
  }
}

test("the harness spawns git under the PATH it started with", async () => {
  await withFixture(async (run) => {
    const { out, err } = await run("plain");
    assertEquals(out.startsWith("ok git version"), true, out);
    assertEquals(err.includes("[bakery-test]"), false, err);
  });
});

test("a PATH that changes mid-run does not stop the harness spawning git", async () => {
  await withFixture(async (run) => {
    const { out } = await run("shadow");
    // Before #229 was fixed this was "caught NotCapable": the bare name resolved
    // through the shadow directory, which the grant never named.
    assertEquals(out.startsWith("ok git version"), true, out);
  });
});
