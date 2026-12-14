import { assert, assertEquals } from "../helpers/assert.ts";
import { REPOSITORY_INSPECTION_EXECUTABLES } from "../../packages/config/src/env.ts";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

async function pinned(tool: "deno" | "nodejs"): Promise<string> {
  const line = (await readFile(".tool-versions", "utf8")).split("\n").find((
    entry,
  ) => entry.startsWith(`${tool} `));
  assert(line, `.tool-versions pins no ${tool}`);
  return line.slice(tool.length + 1).trim();
}

test("the production host installs the Node version .tool-versions pins", async () => {
  const version = await pinned("nodejs");
  const script = await readFile("scripts/deploy/bootstrap-host.sh", "utf8");
  const downloads = [
    ...script.matchAll(/nodejs\.org\/download\/release\/v([0-9.]+)\//g),
  ]
    .map((match) => match[1]);
  assertEquals(downloads, [version]);
  assert(script.includes(`node-v${version}-linux-arm64/bin/node`));
});

test("the production host installs a checksummed deno for deno.check.v1", async () => {
  const script = await readFile("scripts/deploy/bootstrap-host.sh", "utf8");
  assertEquals(
    [...script.matchAll(
      /^download https:\/\/github\.com\/denoland\/deno\/releases\/download\/v([0-9.]+)\/deno-aarch64-unknown-linux-gnu\.zip deno\.zip [0-9a-f]{64}$/gm,
    )].map((match) => match[1]),
    [await pinned("deno")],
  );
  assert(
    script.includes(
      `install -m 0755 "$temporary/deno/deno" ${REPOSITORY_INSPECTION_EXECUTABLES.deno}\n`,
    ),
  );
  assert(/apt-get install .* unzip /.test(script), "unzip is not installed");
});

test("the production host installs and loads the persistent server AppArmor profile", async () => {
  const script = await readFile("scripts/deploy/bootstrap-host.sh", "utf8");
  assert(/apt-get install .* apparmor /.test(script));
  assert(
    script.includes(
      'install -m 0644 "$repo/infra/exec-boundary/apparmor/bakery-server" /etc/apparmor.d/bakery-server\napparmor_parser -r -W /etc/apparmor.d/bakery-server\n',
    ),
  );
});

test("the worker image carries every check tool where the worker looks for it", async () => {
  const image = await readFile("apps/worker/Dockerfile", "utf8");
  assertEquals(
    [...image.matchAll(/^FROM denoland\/deno:bin-([0-9.]+)@/gm)].map((match) =>
      match[1]
    ),
    [await pinned("deno")],
  );
  assert(
    image.includes(
      `COPY --from=repository-check-deno /deno ${REPOSITORY_INSPECTION_EXECUTABLES.deno}\n`,
    ),
  );
  for (const path of Object.values(REPOSITORY_INSPECTION_EXECUTABLES)) {
    assert(
      image.includes(`test -x ${path} `),
      `the image never proves ${path}`,
    );
  }
});

test("CI and the production deploy take their Node version from .tool-versions", async () => {
  for (
    const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/deploy-production.yml",
    ]
  ) {
    const workflow = await readFile(path, "utf8");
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

test("the web image and the dev container build the Node version .tool-versions pins", async () => {
  const version = await pinned("nodejs");
  const web = await readFile("apps/web/Dockerfile", "utf8");
  assertEquals(
    [...web.matchAll(/^FROM node:([0-9.]+)-/gm)].map((match) => match[1]),
    [version],
    "apps/web/Dockerfile",
  );
  const devcontainer = await readFile(".devcontainer/Dockerfile", "utf8");
  assertEquals(
    [...devcontainer.matchAll(/^FROM node:([0-9.]+)-/gm)].map((match) =>
      match[1]
    ),
    [version],
    ".devcontainer/Dockerfile",
  );
});
