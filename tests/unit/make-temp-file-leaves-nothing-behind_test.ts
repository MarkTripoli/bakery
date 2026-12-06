import { assert, assertEquals } from "@std/assert";

Deno.test("a temp file is one file in the named directory and removing it leaves the directory empty", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = await Deno.makeTempFile({ dir, suffix: ".zip" });
    assert(path.startsWith(`${dir}/`));
    assert(path.endsWith(".zip"));
    assertEquals(path.slice(dir.length + 1).includes("/"), false);
    assert((await Deno.stat(path)).isFile);
    await Deno.remove(path);
    const left: string[] = [];
    for await (const entry of Deno.readDir(dir)) left.push(entry.name);
    assertEquals(left, []);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a synchronous temp file honours its prefix and directory the same way", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = Deno.makeTempFileSync({ dir, prefix: "probe-" });
    assert(path.startsWith(`${dir}/probe-`));
    assert((await Deno.stat(path)).isFile);
    Deno.removeSync(path);
    const left: string[] = [];
    for await (const entry of Deno.readDir(dir)) left.push(entry.name);
    assertEquals(left, []);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
