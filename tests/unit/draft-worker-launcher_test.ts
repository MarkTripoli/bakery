import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { DRAFT_WORKER_LAUNCHER } from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { DRAFT_LIMITS } from "../../apps/server/src/modules/knowledge/drafts.ts";
import { readFile, stat } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

test("the launcher pins the worker module, cache and limits the server expects", async () => {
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
  await stat(new URL(worker!.slice("/workspace/".length), root));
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
  assert(
    script.includes('exec /usr/bin/env -i HOME="$WORKER_HOME" NO_COLOR=1 \\'),
  );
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
    ((await stat(new URL("infra/draft-worker/launch.sh", root))).mode! &
      0o111) !== 0,
    "launch.sh is not executable",
  );
});

test("the container starts the server through run-main.sh and grants nothing to run on its own", async () => {
  const compose = await read("infra/compose.yaml");
  assert(
    compose.includes(
      "          cd apps/server\n          exec bash scripts/run-main.sh\n",
    ),
  );
  assert(!/--allow-run/.test(compose), "a Deno run grant");
  assert(!/--allow-all|\s-A\s/.test(compose), "--allow-all");
});

test("the launcher runs the worker under the exec boundary with no network and its own host name", async () => {
  const script = await read("infra/draft-worker/launch.sh");
  assertEquals(
    /^WORKER_BOUNDARY=(.+)$/m.exec(script)?.[1],
    "/workspace/infra/exec-boundary/launch.sh",
  );
  await stat(new URL("infra/exec-boundary/launch.sh", root));
  assert(script.includes('[ -x "$WORKER_BOUNDARY" ] || exit 70'));
  const afterExec = script.slice(script.indexOf("exec /usr/bin/env -i"));
  assert(
    afterExec.startsWith(
      'exec /usr/bin/env -i HOME="$WORKER_HOME" NO_COLOR=1 \\\n  "$WORKER_BOUNDARY" --ro-root --env HOME --env NO_COLOR \\\n  --no-net --hostname bakery-draft-worker -- \\',
    ),
    "the worker does not start inside the boundary",
  );
  assert(
    afterExec.indexOf("$WORKER_BOUNDARY") < afterExec.indexOf("$WORKER_NODE"),
  );
  assert(!script.includes("unshare"), "a second namespace path");
});

test("the server container runs as the configured uid, default 1000, under the exec boundary's seccomp profile with every capability dropped", async () => {
  const compose = await read("infra/compose.yaml");
  const start = compose.indexOf("\n  server:\n");
  assert(start >= 0, "no server service");
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  const server = next < 0 ? rest : rest.slice(0, next + 1);
  assert(
    server.includes(
      '    user: "${BAKERY_SERVER_UID:-1000}:${BAKERY_SERVER_GID:-1000}"\n    cap_drop: ["ALL"]\n    security_opt:\n      - seccomp=./exec-boundary/seccomp.json\n      - no-new-privileges:true\n      - systempaths=unconfined\n',
    ),
    "the server service does not run under the exec boundary profile",
  );
  assert(!/cap_add|privileged|apparmor/.test(server), "added privilege");
  assertEquals(server.match(/unconfined/g), ["unconfined"]);
  const boundaryProfile = JSON.parse(
    await read("infra/exec-boundary/seccomp.json"),
  ) as { defaultAction: string };
  assertEquals(boundaryProfile.defaultAction, "SCMP_ACT_ERRNO");
  const profile = JSON.parse(await read("infra/draft-worker/seccomp.json")) as {
    defaultAction: string;
    syscalls: {
      names: string[];
      action: string;
      args?: { index: number; value: number; op: string }[];
      includes?: unknown;
    }[];
  };
  assertEquals(profile.defaultAction, "SCMP_ACT_ERRNO");
  const otherNamespaces = 0x7E020000 & ~(0x10000000 | 0x40000000 | 0x04000000);
  const added = profile.syscalls.slice(-3);
  assertEquals(added.map((rule) => rule.names), [
    ["unshare"],
    ["clone"],
    ["sethostname"],
  ]);
  for (const rule of added.slice(0, 2)) {
    assertEquals(rule.args, [{
      index: 0,
      value: otherNamespaces,
      op: "SCMP_CMP_MASKED_EQ",
    }]);
  }
  for (const rule of added) {
    assertEquals(rule.action, "SCMP_ACT_ALLOW");
    assertEquals(rule.includes, undefined);
  }
});
