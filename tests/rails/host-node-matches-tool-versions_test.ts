import { assert, assertEquals } from "@std/assert";

async function pinned(tool: "deno" | "nodejs"): Promise<string> {
  const line = (await Deno.readTextFile(".tool-versions")).split("\n").find((
    entry,
  ) => entry.startsWith(`${tool} `));
  assert(line, `.tool-versions pins no ${tool}`);
  return line.slice(tool.length + 1).trim();
}

Deno.test("the production host installs the Node version .tool-versions pins", async () => {
  const version = await pinned("nodejs");
  const script = await Deno.readTextFile("scripts/deploy/bootstrap-host.sh");
  const downloads = [
    ...script.matchAll(/nodejs\.org\/download\/release\/v([0-9.]+)\//g),
  ]
    .map((match) => match[1]);
  assertEquals(downloads, [version]);
  assert(script.includes(`node-v${version}-linux-arm64/bin/node`));
});

Deno.test("the production host installs a checksummed deno for deno.check.v1", async () => {
  const script = await Deno.readTextFile("scripts/deploy/bootstrap-host.sh");
  assertEquals(
    [...script.matchAll(
      /^download https:\/\/github\.com\/denoland\/deno\/releases\/download\/v([0-9.]+)\/deno-aarch64-unknown-linux-gnu\.zip deno\.zip [0-9a-f]{64}$/gm,
    )].map((match) => match[1]),
    [await pinned("deno")],
  );
  assert(
    script.includes('install -m 0755 "$temporary/deno/deno" /usr/bin/deno'),
  );
  assert(/apt-get install .* unzip /.test(script), "unzip is not installed");
});

Deno.test("CI and the production deploy take their Node version from .tool-versions", async () => {
  for (
    const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/deploy-production.yml",
    ]
  ) {
    const workflow = await Deno.readTextFile(path);
    assertEquals(
      [...workflow.matchAll(/node-version: /g)].length,
      0,
      `${path} names a literal Node version`,
    );
    assert(
      workflow.includes("node-version-file: .tool-versions"),
      `${path} does not read .tool-versions`,
    );
  }
});

Deno.test("the web image and the dev container build the Node version .tool-versions pins", async () => {
  const version = await pinned("nodejs");
  const web = await Deno.readTextFile("apps/web/Dockerfile");
  assertEquals(
    [...web.matchAll(/^FROM node:([0-9.]+)-/gm)].map((match) => match[1]),
    [version],
    "apps/web/Dockerfile",
  );
  const devcontainer = await Deno.readTextFile(".devcontainer/Dockerfile");
  assertEquals(
    [...devcontainer.matchAll(/^FROM node:([0-9.]+)-/gm)].map((match) =>
      match[1]
    ),
    [version],
    ".devcontainer/Dockerfile",
  );
});
