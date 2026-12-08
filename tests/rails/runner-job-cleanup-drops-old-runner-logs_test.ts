import { tmpdir } from "node:os";
import {
  chmodSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
} from "node:fs";
import { assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import { removeTreeSync } from "../../scripts/ci/temp-tree.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { test } from "node:test";

const repository = new URL("../../", import.meta.url).pathname;
const CLEANUP = join(repository, "scripts/runner-host/runner-job-cleanup.sh");
const DAY_MS = 86_400_000;

test("a runner job cleanup drops this runner's own logs after three days", async () => {
  const root = mkdtempSync(join(tmpdir(), "bakery-job-cleanup-"));
  try {
    const bin = join(root, "bin");
    const diag = join(root, "runner/_diag/pages");
    mkdirSync(bin);
    mkdirSync(diag, { recursive: true });
    writeFileSync(join(bin, "id"), "#!/bin/sh\necho ci-runner\n");
    writeFileSync(
      join(bin, "find"),
      `#!/bin/sh
case "$1" in "${root}"/*) exec /usr/bin/find "$@" ;; esac
`,
    );
    chmodSync(join(bin, "id"), 0o755);
    chmodSync(join(bin, "find"), 0o755);
    const log = (name: string, ageDays: number) => {
      const path = join(diag, name);
      writeFileSync(path, name);
      const written = new Date(Date.now() - ageDays * DAY_MS);
      utimesSync(path, written, written);
    };
    log("old.log", 5);
    log("stale.log", 3.5);
    log("recent.log", 1);

    const run = await commandOutput("bash", {
      args: [CLEANUP, "10"],
      env: {
        BAKERY_RUNNER_HOME: join(root, "runner"),
        PATH: `${bin}:/usr/bin:/bin`,
      },
    });

    assertEquals(run.code, 0);
    assertEquals(readdirSync(diag), [
      "recent.log",
    ]);
  } finally {
    removeTreeSync(root);
  }
});
