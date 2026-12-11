import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { SERVER_ARTIFACT_PROBE_LAUNCHER } from "../../apps/server/src/modules/knowledge/probe.ts";
import { RUN_MAIN } from "../helpers/run-main-boundary.ts";

const repoRoot = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");

test("the default launcher is the file the repository ships", async () => {
  assertEquals(
    SERVER_ARTIFACT_PROBE_LAUNCHER,
    `${repoRoot}/infra/server-exec/artifact-probe.mjs`,
  );
  const info = await Deno.stat(SERVER_ARTIFACT_PROBE_LAUNCHER);
  assert(info.isFile, "the default launcher is not a file");
  assert(
    (info.mode ?? 0) & 0o111,
    "the default launcher is not executable",
  );
});

test("the broker's launcher table names the files the server asks for", async () => {
  const { LAUNCHERS } = await import("../../infra/server-exec/broker.mjs");
  assertEquals(LAUNCHERS, {
    git: `${repoRoot}/infra/server-exec/git.mjs`,
    "draft-systemd": `${repoRoot}/infra/server-exec/draft-systemd.mjs`,
    "artifact-probe": SERVER_ARTIFACT_PROBE_LAUNCHER,
    "draft-worker": `${repoRoot}/infra/draft-worker/launch.sh`,
    "repository-ancestors":
      `${repoRoot}/infra/server-exec/repository-ancestors.mjs`,
    "plugin-typecheck": `${repoRoot}/infra/server-exec/plugin-typecheck.mjs`,
  });
  for (const path of Object.values(LAUNCHERS) as string[]) {
    assert((await Deno.stat(path)).isFile, path);
  }
  const script = await readFile(RUN_MAIN, "utf8");
  assertEquals(script.match(/--exec/g)?.length, 1);
  assert(script.includes('--exec "$node_binary")'));
  assert(
    script.includes('"$node_binary" "$broker" "$broker_socket"'),
    "run-main.sh does not start the broker",
  );
  assert(
    script.includes(
      '"$boundary" "${boundary_arguments[@]}" -- \\\n  "$node_binary"',
    ),
    "the server does not start inside the boundary",
  );
});
