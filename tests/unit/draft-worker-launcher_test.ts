import { assert, assertEquals } from "@std/assert";
import { DRAFT_WORKER_LAUNCHER } from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { DRAFT_LIMITS } from "../../apps/server/src/modules/knowledge/drafts.ts";

const root = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, root));

Deno.test("the launcher pins the worker module, cache and limits the server expects", async () => {
  const script = await read("infra/draft-worker/launch.sh");
  // The server's constant is where the repository is mounted in the image.
  assertEquals(
    DRAFT_WORKER_LAUNCHER,
    "/workspace/infra/draft-worker/launch.sh",
  );
  const worker = /^WORKER_MODULE=(.+)$/m.exec(script)?.[1];
  assertEquals(
    worker,
    "/workspace/apps/server/src/modules/knowledge/draft-import-worker.ts",
  );
  await Deno.stat(new URL(worker!.slice("/workspace/".length), root));
  assertEquals(
    /^WORKER_DRAFTS=(.+)$/m.exec(script)?.[1],
    "/workspace/apps/server/src/modules/knowledge/drafts.ts",
  );
  assertEquals(
    /^WORKER_LORO=(.+)$/m.exec(script)?.[1],
    "/workspace/apps/server/node_modules/loro-crdt",
  );
  assertEquals(
    /^WORKER_NODE=(.+)$/m.exec(script)?.[1],
    "/usr/local/bin/node",
  );
  for (
    const flag of [
      `--max-old-space-size=${DRAFT_LIMITS.processHeapMegabytes}`,
      `--wasm-max-mem-pages=${DRAFT_LIMITS.processWasmPages}`,
    ]
  ) {
    assert(script.includes(`  ${flag} \\`), flag);
  }
  assert(
    script.includes(
      `  /usr/bin/prlimit --data=${DRAFT_LIMITS.processDataBytes} --cpu=${DRAFT_LIMITS.processCpuSeconds} --core=0 -- \\`,
    ),
    "prlimit bounds",
  );
  // The CPU backstop never undercuts the parent's typed deadline (#305): it
  // covers both wall budgets plus a second, as RuntimeMaxSec does for systemd.
  assertEquals(
    DRAFT_LIMITS.processCpuSeconds,
    Math.ceil(
      (DRAFT_LIMITS.workerStartupMs + DRAFT_LIMITS.workerRuntimeMs) / 1_000,
    ) + 1,
  );
  assert(script.includes("  --permission \\"));
  for (
    const grant of [
      "$WORKER_MODULE",
      "$WORKER_DRAFTS",
      "$WORKER_LORO",
      "$loro",
    ]
  ) {
    assert(script.includes(`  "--allow-fs-read=${grant}" \\`), grant);
  }
  assert(script.includes("exec /usr/bin/env -i \\"));
  assert(script.includes('  "$WORKER_NODE" \\'));
  const afterExec = script.slice(script.indexOf("exec /usr/bin/env -i"));
  assert(!/\$[@*1-9#]|\$\{?[A-Z_]*ARG/.test(afterExec), "argv reaches Node");
  const commands = script.split("\n").filter((line) => !line.startsWith("#"))
    .join("\n");
  assert(
    !/--allow-(?!fs-read=)|--(?:eval|print|require|import)\b|-[epr]\b|NODE_OPTIONS/
      .test(commands),
    "a permission beyond reading the worker's files, or an eval flag",
  );
  assert(
    ((await Deno.stat(new URL("infra/draft-worker/launch.sh", root))).mode! &
      0o111) !== 0,
    "launch.sh is not executable",
  );
});

Deno.test("the container grants the server exactly the draft and git launchers and stat, and nothing else to run", async () => {
  const compose = await read("infra/compose.yaml");
  const grants = [...compose.matchAll(/--allow-run=([^\s"]+)/g)].map((m) =>
    m[1]
  );
  assertEquals(grants, [
    `${DRAFT_WORKER_LAUNCHER},/workspace/infra/server-exec/git.sh,/usr/bin/stat`,
  ]);
  assert(!/--allow-run(?!=)/.test(compose), "an unscoped --allow-run");
  assert(!/--allow-all|\s-A\s/.test(compose), "--allow-all");
});
