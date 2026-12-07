// Not a test of the security lane: a fixture the lane-home rail
// (tests/rails/lane-home-isolation_test.ts) runs through the real lane runner to
// see the runner report what a lane wrote into its isolated HOME. Two entries
// at the top of HOME, one of them a directory.
import { test } from "node:test";
import process from "node:process";
import { mkdir, writeFile } from "node:fs/promises";

test("writes two entries into the isolated HOME", async () => {
  const home = process.env.HOME!;
  await writeFile(`${home}/written-a`, "x");
  await mkdir(`${home}/.written-dir`);
  await writeFile(`${home}/.written-dir/b`, "x");
});
