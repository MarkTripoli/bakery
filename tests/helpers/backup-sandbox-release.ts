import { join } from "node:path";

/**
 * `$root/background`, as a link to the repository, so the script under test
 * sees a release checkout and runs the repository's real manifest command line.
 */
export async function installReleaseManifestShim(
  opt: string,
  repo: string,
): Promise<void> {
  await Deno.symlink(repo, join(opt, "background"));
}

/** A `node` on the sandbox PATH that runs the real Node binary. */
export async function installNodeWrapper(bin: string): Promise<void> {
  await Deno.writeTextFile(
    join(bin, "node"),
    `#!/bin/sh\nexec ${JSON.stringify(Deno.execPath())} "$@"\n`,
    { mode: 0o755 },
  );
}

/**
 * A directory of wrappers for every system tool except `node`, so a test that
 * needs "Node is not installed" does not depend on whether the host has
 * /usr/bin/node (a dev or CI host may).
 */
export async function toolsWithoutNode(dir: string): Promise<string> {
  const tools = join(dir, "tools-without-node");
  await Deno.mkdir(tools);
  const seen = new Set<string>(["node"]);
  for (const source of ["/usr/bin", "/bin"]) {
    for await (const entry of Deno.readDir(source)) {
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      await Deno.writeTextFile(
        join(tools, entry.name),
        `#!/bin/sh\nexec ${JSON.stringify(join(source, entry.name))} "$@"\n`,
        { mode: 0o755 },
      );
    }
  }
  return tools;
}
