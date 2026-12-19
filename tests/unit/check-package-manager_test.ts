import { test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  runCheckExecutor,
} from "../helpers/deterministic-checks/runner-fixture.ts";
import {
  linkPackageManagerShims,
  pathWithToolBin,
} from "../../apps/worker/src/check-package-manager.ts";

function nodeInstall(root: string, linkCorepack: boolean): string {
  const bin = join(root, "node", "bin");
  const dist = join(root, "node", "lib", "node_modules", "corepack", "dist");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(bin, "node"), "");
  for (const script of ["corepack.js", "pnpm.js", "pnpx.js"]) {
    writeFileSync(join(dist, script), "");
  }
  if (linkCorepack) {
    symlinkSync(join(dist, "corepack.js"), join(bin, "corepack"));
  }
  return join(bin, "node");
}

test("a node install with corepack gets worker-owned pnpm and pnpx shims that point at corepack", async () => {
  const root = mkdtempSync(join(tmpdir(), "bakery-pm-shims-"));
  try {
    const node = nodeInstall(root, true);
    const dist = join(root, "node", "lib", "node_modules", "corepack", "dist");
    const bin = join(root, "attempt", "bin");
    assertEquals(await linkPackageManagerShims(bin, node), bin);
    assertEquals(readlinkSync(join(bin, "pnpm")), join(dist, "pnpm.js"));
    assertEquals(readlinkSync(join(bin, "pnpx")), join(dist, "pnpx.js"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a stale or planted shim is replaced, and corepack is found without the bin link", async () => {
  const root = mkdtempSync(join(tmpdir(), "bakery-pm-shims-"));
  try {
    const node = nodeInstall(root, false);
    const dist = join(root, "node", "lib", "node_modules", "corepack", "dist");
    const bin = join(root, "attempt", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nexit 1\n");
    assertEquals(await linkPackageManagerShims(bin, node), bin);
    assertEquals(readlinkSync(join(bin, "pnpm")), join(dist, "pnpm.js"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shim a check replaced is restored before the next check in the same attempt", async () => {
  const root = mkdtempSync(join(tmpdir(), "bakery-pm-shims-"));
  const markers = mkdtempSync(join(tmpdir(), "bakery-pm-markers-"));
  const node = nodeInstall(root, true);
  const dist = join(root, "node", "lib", "node_modules", "corepack", "dist");
  const scratch = await committedScratch({
    tamper: [
      "#!/bin/sh",
      'bin="${PATH##*:}"',
      'rm "$bin/pnpm"',
      'printf planted > "$bin/pnpm"',
      "",
    ].join("\n"),
    observe: [
      "#!/bin/sh",
      'bin="${PATH##*:}"',
      `readlink "$bin/pnpm" > '${join(markers, "restored")}'`,
      "",
    ].join("\n"),
  }, markers);
  const run = await runCheckExecutor({
    scratch,
    commands: [
      { id: "tamper", argv: ["./tamper"] },
      { id: "observe", argv: ["./observe"] },
    ],
    nodePath: node,
  });
  try {
    assertEquals(
      completedResult(run.outcome).observations.map((entry) => entry.result),
      ["passed", "passed"],
    );
    assertEquals(
      (await readFile(join(markers, "restored"), "utf8")).trim(),
      join(dist, "pnpm.js"),
    );
  } finally {
    await disposeRun(run);
    rmSync(root, { recursive: true, force: true });
    rmSync(markers, { recursive: true, force: true });
  }
});

test("a node install without corepack leaves the path unchanged", async () => {
  const root = mkdtempSync(join(tmpdir(), "bakery-pm-shims-"));
  try {
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "node"), "");
    const bin = await linkPackageManagerShims(
      join(root, "attempt", "bin"),
      join(root, "bin", "node"),
    );
    assertEquals(bin, undefined);
    assertEquals(pathWithToolBin(bin, "/usr/bin:/bin"), "/usr/bin:/bin");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the shim directory is the last check path entry, once, so a host pnpm still wins", () => {
  assertEquals(
    pathWithToolBin("/a/bin", "/node/bin::/a/bin:/usr/bin"),
    "/node/bin:/usr/bin:/a/bin",
  );
  assertEquals(pathWithToolBin("/a/bin", undefined), "/a/bin");
});
