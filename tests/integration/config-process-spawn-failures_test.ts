import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  Command,
  isNotFound,
  isPermissionDenied,
} from "../../packages/config/src/process.ts";

async function withDirectory(
  run: (directory: string) => void | Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "bakery process "));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a program that is not executable fails as permission denied", async () => {
  await withDirectory(async (directory) => {
    const program = join(directory, "not-executable");
    await writeFile(program, "#!/bin/sh\nexit 0\n");
    await chmod(program, 0o644);
    const error = assertThrows(() => new Command(program).spawn());
    assertEquals(isPermissionDenied(error), true, String(error));
    assertEquals(isNotFound(error), false, String(error));
  });
});

test("a program that does not exist fails as not found", async () => {
  await withDirectory((directory) => {
    const error = assertThrows(() =>
      new Command(join(directory, "missing")).spawn()
    );
    assertEquals(isNotFound(error), true, String(error));
    assertEquals(isPermissionDenied(error), false, String(error));
  });
});

test("a program named by a file URL runs from a path with a space", async () => {
  await withDirectory(async (directory) => {
    const nested = join(directory, "with space");
    await mkdir(nested);
    const program = join(nested, "hello");
    await writeFile(program, "#!/bin/sh\nprintf ran\n");
    await chmod(program, 0o755);
    const result = await new Command(pathToFileURL(program), {
      cwd: pathToFileURL(nested),
    }).output();
    assertEquals(result.code, 0);
    assertEquals(new TextDecoder().decode(result.stdout), "ran");
  });
});

test("a relative program is judged against the command's working directory", async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, "tool"), "#!/bin/sh\nexit 0\n");
    await chmod(join(directory, "tool"), 0o644);
    const error = assertThrows(() =>
      new Command("./tool", { cwd: directory }).spawn()
    );
    assertEquals(isPermissionDenied(error), true, String(error));
    assertEquals(isNotFound(error), false, String(error));
  });
});
