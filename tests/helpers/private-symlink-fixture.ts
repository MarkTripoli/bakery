import { commandOutput } from "./command-output.ts";
import { relative, resolve } from "node:path";

/** Deno 2.9 cannot create symlinks with path-scoped write grants. */
export async function createPrivateFixtureSymlink(
  target: string,
  link: string,
): Promise<void> {
  const temporary = resolve(
    process.env["TMPDIR"] ?? process.env["TMP"] ?? process.env["TEMP"] ??
      "/tmp",
  );
  for (const path of [target, link]) {
    const within = relative(temporary, resolve(path));
    if (
      !within || within === ".." || within.startsWith("../") ||
      within.startsWith("/")
    ) {
      throw new Error("FIXTURE_SYMLINK_OUTSIDE_TEMPORARY_DIRECTORY");
    }
  }
  const result = await commandOutput("node", {
    args: [
      "-e",
      "require('node:fs').symlinkSync(process.argv[1], process.argv[2])",
      target,
      link,
    ],
  });
  if (!result.success) throw new Error("FIXTURE_SYMLINK_CREATE_FAILED");
}
