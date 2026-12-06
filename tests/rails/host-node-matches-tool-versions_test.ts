import { assert, assertEquals } from "@std/assert";

async function pinnedNode(): Promise<string> {
  const line = (await Deno.readTextFile(".tool-versions")).split("\n").find((
    entry,
  ) => entry.startsWith("nodejs "));
  assert(line, ".tool-versions pins no nodejs");
  return line.slice("nodejs ".length).trim();
}

Deno.test("the production host installs the Node version .tool-versions pins", async () => {
  const version = await pinnedNode();
  const script = await Deno.readTextFile("scripts/deploy/bootstrap-host.sh");
  const downloads = [
    ...script.matchAll(/nodejs\.org\/download\/release\/v([0-9.]+)\//g),
  ]
    .map((match) => match[1]);
  assertEquals(downloads, [version]);
  assert(script.includes(`node-v${version}-linux-arm64/bin/node`));
});

Deno.test("CI and the production deploy run the Node version .tool-versions pins", async () => {
  const version = await pinnedNode();
  const ci = await Deno.readTextFile(".github/workflows/ci.yml");
  assertEquals(/^ {2}NODE_VERSION: (\S+)$/m.exec(ci)?.[1], version);
  const deploy = await Deno.readTextFile(
    ".github/workflows/deploy-production.yml",
  );
  assertEquals(
    [...deploy.matchAll(/node-version: "([^"]+)"/g)].map((match) => match[1]),
    [version],
  );
});

Deno.test("the web image and the dev container build the Node version .tool-versions pins", async () => {
  const version = await pinnedNode();
  for (const path of ["apps/web/Dockerfile", ".devcontainer/Dockerfile"]) {
    const dockerfile = await Deno.readTextFile(path);
    assertEquals(
      [...dockerfile.matchAll(/^ARG NODE_VERSION=(\S+)$/gm)].map((match) =>
        match[1]
      ),
      [version],
      path,
    );
  }
});
