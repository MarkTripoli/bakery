import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  parseAllowRun,
  spawnAllowed,
} from "../../scripts/node-test/spawn-allow.mjs";
import process from "node:process";

const SEARCH_PATH = "/usr/bin:/bin";
const GIT_ONLY = { kind: "list", entries: ["git", "/usr/bin/git"] };

test("a lane's grant is read as everything, nothing or a list", () => {
  assertEquals(parseAllowRun(undefined), { kind: "any" });
  assertEquals(parseAllowRun("(all)"), { kind: "any" });
  assertEquals(parseAllowRun("(none)"), { kind: "none" });
  assertEquals(parseAllowRun("git,/usr/bin/git"), GIT_ONLY);
});

test("a listed binary may run by name or by path and nothing else may", () => {
  assert(spawnAllowed("git", GIT_ONLY, SEARCH_PATH));
  assert(spawnAllowed("/usr/bin/git", GIT_ONLY, SEARCH_PATH));
  assert(!spawnAllowed("sh", GIT_ONLY, SEARCH_PATH));
  assert(!spawnAllowed("/bin/sh", GIT_ONLY, SEARCH_PATH));
  assert(!spawnAllowed("env", GIT_ONLY, SEARCH_PATH));
});

test("a lane that may run nothing refuses even a listed name", () => {
  assert(!spawnAllowed("git", { kind: "none" }, SEARCH_PATH));
  assert(spawnAllowed("sh", { kind: "any" }, SEARCH_PATH));
});

test("a lane refuses to spawn a binary outside its list and still runs one on it", () => {
  const previous = process.env.BAKERY_TEST_ALLOW_RUN;
  process.env.BAKERY_TEST_ALLOW_RUN = "git,/usr/bin/git";
  try {
    let refusal: unknown;
    try {
      new Deno.Command("sh", { args: ["-c", "true"] }).outputSync();
    } catch (error) {
      refusal = error;
    }
    assertEquals((refusal as Error | undefined)?.name, "NotCapable");
    const listed = new Deno.Command("git", { args: ["--version"] })
      .outputSync();
    assertEquals(listed.code, 0);
  } finally {
    if (previous === undefined) delete process.env.BAKERY_TEST_ALLOW_RUN;
    else process.env.BAKERY_TEST_ALLOW_RUN = previous;
  }
});
