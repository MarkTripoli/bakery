import { assertEquals } from "@std/assert";
import { join } from "node:path";
import { removeTreeSync } from "../../scripts/ci/temp-tree.ts";

const repository = new URL("../../", import.meta.url).pathname;
const CLEANUP = join(repository, "scripts/runner-host/runner-job-cleanup.sh");
const DAY_MS = 86_400_000;

Deno.test("a runner job cleanup drops this runner's own logs after three days", async () => {
  const root = Deno.makeTempDirSync({ prefix: "bakery-job-cleanup-" });
  try {
    const bin = join(root, "bin");
    const diag = join(root, "runner/_diag/pages");
    Deno.mkdirSync(bin);
    Deno.mkdirSync(diag, { recursive: true });
    Deno.writeTextFileSync(join(bin, "id"), "#!/bin/sh\necho ci-runner\n");
    Deno.writeTextFileSync(
      join(bin, "find"),
      `#!/bin/sh
case "$1" in "${root}"/*) exec /usr/bin/find "$@" ;; esac
`,
    );
    Deno.chmodSync(join(bin, "id"), 0o755);
    Deno.chmodSync(join(bin, "find"), 0o755);
    const log = (name: string, ageDays: number) => {
      const path = join(diag, name);
      Deno.writeTextFileSync(path, name);
      const written = new Date(Date.now() - ageDays * DAY_MS);
      Deno.utimeSync(path, written, written);
    };
    log("old.log", 5);
    log("stale.log", 3.5);
    log("recent.log", 1);

    const run = await new Deno.Command("bash", {
      args: [CLEANUP, "10"],
      env: {
        BAKERY_RUNNER_HOME: join(root, "runner"),
        PATH: `${bin}:/usr/bin:/bin`,
      },
    }).output();

    assertEquals(run.code, 0);
    assertEquals([...Deno.readDirSync(diag)].map((entry) => entry.name), [
      "recent.log",
    ]);
  } finally {
    removeTreeSync(root);
  }
});
