import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function installReleaseManifestShim(
  opt: string,
  repo: string,
): Promise<void> {
  await symlink(repo, join(opt, "background"));
}

export async function installNodeWrapper(bin: string): Promise<void> {
  await writeFile(
    join(bin, "node"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { mode: 0o755 },
  );
}

export async function toolsWithoutNode(dir: string): Promise<string> {
  const tools = join(dir, "tools-without-node");
  await mkdir(tools);
  const seen = new Set<string>(["node"]);
  for (const source of ["/usr/bin", "/bin"]) {
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      await writeFile(
        join(tools, entry.name),
        `#!/bin/sh\nexec ${JSON.stringify(join(source, entry.name))} "$@"\n`,
        { mode: 0o755 },
      );
    }
  }
  return tools;
}
