import { test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import { checkCacheEnvironment } from "../../apps/worker/src/check-network.ts";
import {
  CHECK_INSTALL_ENVIRONMENT,
  CHECK_INSTALL_NETWORK_CONCURRENCY,
} from "../../apps/worker/src/check-install-retry.ts";

const PNPM_VERSION = "12.23.0";

function withProject(run: (project: string, root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "bakery-pnpm-settings-"));
  try {
    const project = join(root, "project");
    mkdirSync(project);
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({
        name: "pnpm-settings-probe",
        packageManager: `pnpm@${PNPM_VERSION}`,
      }),
    );
    run(project, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function realPnpm(
  cwd: string,
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
): string {
  const { pnpm_config_network_concurrency: _inherited, ...ambient } =
    process.env;
  return execFileSync("pnpm", [...args], {
    cwd,
    env: { ...ambient, ...environment },
    encoding: "utf8",
  }).trim();
}

test("the real pnpm 12.23.0 keeps its store in the check cache, so the offline repair reads what the check installed", () => {
  withProject((project, root) => {
    const environment = checkCacheEnvironment(join(root, "cache"));
    const store = environment.pnpm_config_store_dir!;
    mkdirSync(store, { recursive: true });
    assertEquals(readdirSync(store), []);
    assertEquals(realPnpm(project, ["--version"], environment), PNPM_VERSION);
    const used = realPnpm(project, ["store", "path"], environment);
    assert(used.startsWith(`${store}/`), used);
    const legacy = realPnpm(project, ["store", "path"], {
      npm_config_store_dir: store,
    });
    assertEquals(legacy.startsWith(store), false);
  });
});

test("the real pnpm 12.23.0 reads the install network concurrency the check sets", () => {
  withProject((project) => {
    const read = (environment: Readonly<Record<string, string>>) =>
      realPnpm(project, ["config", "get", "network-concurrency"], environment);
    assertEquals(
      read(CHECK_INSTALL_ENVIRONMENT),
      CHECK_INSTALL_NETWORK_CONCURRENCY,
    );
    assertEquals(
      read({
        npm_config_network_concurrency: CHECK_INSTALL_NETWORK_CONCURRENCY,
      }),
      "undefined",
    );
  });
});
