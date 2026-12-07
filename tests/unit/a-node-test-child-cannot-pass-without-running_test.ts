import { assert, assertStringIncludes } from "@std/assert";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { nodeEvalArgs, nodeTestArgs } from "../helpers/node-child.ts";

const repository = fileURLToPath(new URL("../../", import.meta.url));

function run(args: string[]) {
  return spawnSync("node", args, {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
}

function fixture(name: string): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
}

Deno.test("a node test child runs its tests", () => {
  const passed = run(nodeTestArgs(fixture("node-child-passes.fixture.ts")));
  assert(passed.status === 0, passed.stderr);
  assertStringIncludes(passed.stdout, "CHILD_TEST_RAN");
});

Deno.test("a node test child exits non-zero when its test fails", () => {
  const failed = run(nodeTestArgs(fixture("node-child-fails.fixture.ts")));
  assert(failed.status !== 0, failed.stdout);
  assertStringIncludes(failed.stdout, "CHILD_TEST_FAILED");
});

Deno.test("a node eval child takes typed source from outside the repository", () => {
  const printed = spawnSync(
    "node",
    nodeEvalArgs(
      'const label: string = "EVAL_RAN"; console.log(label, Deno.pid > 0);',
    ),
    { cwd: "/", encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  assert(printed.status === 0, printed.stderr);
  assertStringIncludes(printed.stdout, "EVAL_RAN true");
});
