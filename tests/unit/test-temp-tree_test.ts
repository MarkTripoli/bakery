import { assert, assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import { entriesOf, removeTreeSync } from "../../scripts/ci/temp-tree.ts";
import { prefixesOf } from "../../scripts/ci/test-temp-root.ts";
import { mkdir, writeFile, chmod, symlink, stat } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

// #242: the helper that removes what tests leave behind has to cope with what
// they leave behind on purpose, and must never reach outside the tree it is given.

async function scratch(run: (dir: string) => Promise<void>) {
  const dir = await makeTempDir({ prefix: "bakery-temp-tree-test-" });
  try {
    await run(dir);
  } finally {
    removeTreeSync(dir);
  }
}

test("a tree with a locked directory inside it is removed", async () => {
  await scratch(async (dir) => {
    const tree = join(dir, "tree");
    await mkdir(join(tree, "a", "locked", "deeper"), { recursive: true });
    await writeFile(join(tree, "a", "locked", "deeper", "f"), "x");
    await writeFile(join(tree, "a", "ordinary"), "y");
    await chmod(join(tree, "a", "locked"), 0o000);
    await chmod(join(tree, "a"), 0o500);
    removeTreeSync(tree);
    assertEquals(entriesOf(dir), []);
  });
});

test("a path that is already gone is not an error, and a single file is removed", async () => {
  await scratch(async (dir) => {
    removeTreeSync(join(dir, "never-existed"));
    const file = join(dir, "file");
    await writeFile(file, "x");
    removeTreeSync(file);
    assertEquals(entriesOf(dir), []);
  });
});

test("a symlink in the tree is removed as a link, and what it points at is left alone", async () => {
  await scratch(async (dir) => {
    const outside = join(dir, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep"), "keep");
    await chmod(outside, 0o500);
    const tree = join(dir, "tree");
    await mkdir(tree);
    await symlink(outside, join(tree, "link"));
    removeTreeSync(tree);
    assertEquals(entriesOf(dir), ["outside"]);
    assertEquals(entriesOf(outside), ["keep"]);
    assertEquals(
      (await stat(outside)).mode! & 0o777,
      0o500,
      "the link's target was not made accessible",
    );
    await chmod(outside, 0o700);
  });
});

test("leaked entries are grouped by their name without the random suffix, most common first, and capped", () => {
  const names = [
    ...Array.from(
      { length: 5 },
      (_, i) => `bakery-coordinator-repo-${"abcdef"[i]}1B2c3D4e5`,
    ),
    "bakery-claude-quota-other-Zz91Qq",
    "bakery-claude-quota-other-Yy82Ww",
    "short",
  ];
  assertEquals(prefixesOf(names), {
    "bakery-coordinator-repo": 5,
    "bakery-claude-quota-other": 2,
    "short": 1,
  });
  const many = Array.from({ length: 40 }, (_, i) => `bakery-p${i}-ab12cd34`);
  assert(Object.keys(prefixesOf(many)).length <= 12);
});

// #252: a temp path that a test swapped for a symlink must be removed as the
// link it is. `chmod` follows a link, so acting on the path first would change
// the modes of whatever it points at, outside the tree being cleaned.

const modeOf = async (path: string) => (await stat(path)).mode! & 0o777;

test("a temp path that is itself a symlink to a directory is removed as a link: its target keeps its contents and its modes", async () => {
  await scratch(async (dir) => {
    const target = join(dir, "target");
    const inner = join(target, "inner");
    await mkdir(inner, { recursive: true });
    await writeFile(join(inner, "keep"), "keep");
    await chmod(inner, 0o755);
    await chmod(target, 0o755);
    const link = join(dir, "link");
    await symlink(target, link);
    removeTreeSync(link);
    assertEquals(entriesOf(dir), ["target"], "only the link was removed");
    assertEquals(entriesOf(inner), ["keep"]);
    assertEquals(await modeOf(target), 0o755, "the target's mode was changed");
    assertEquals(
      await modeOf(inner),
      0o755,
      "a directory below the target was changed",
    );
  });
});

test("a temp path that is a symlink to a file is removed as a link, and the file keeps its mode", async () => {
  await scratch(async (dir) => {
    const file = join(dir, "file");
    await writeFile(file, "keep");
    await chmod(file, 0o444);
    const link = join(dir, "link");
    await symlink(file, link);
    removeTreeSync(link);
    assertEquals(entriesOf(dir), ["file"]);
    assertEquals(await modeOf(file), 0o444, "the file's mode was changed");
  });
});

test("a dangling symlink as the temp path is removed without error", async () => {
  await scratch(async (dir) => {
    const link = join(dir, "link");
    await symlink(join(dir, "nowhere"), link);
    removeTreeSync(link);
    assertEquals(entriesOf(dir), []);
  });
});

test("nothing is reported inside a symlink, only inside the directory it was made as", async () => {
  await scratch(async (dir) => {
    const target = join(dir, "target");
    await mkdir(target);
    await writeFile(join(target, "inside"), "x");
    const link = join(dir, "link");
    await symlink(target, link);
    assertEquals(entriesOf(target), ["inside"]);
    assertEquals(
      entriesOf(link),
      [],
      "a link's target was listed as if it were inside the link",
    );
  });
});
