import { assert, assertEquals } from "@std/assert";
import { SERVER_ARTIFACT_PROBE_LAUNCHER } from "../../apps/server/src/modules/knowledge/probe.ts";
import { RUN_MAIN, runMainBoundary } from "../helpers/run-main-boundary.ts";

const repoRoot = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");

Deno.test("the default launcher is the file the repository ships", async () => {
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

Deno.test("the server's exec list names the launcher it will spawn", async () => {
  const script = await Deno.readTextFile(RUN_MAIN);
  const { serverExecs } = runMainBoundary(script);
  assert(
    serverExecs.includes(SERVER_ARTIFACT_PROBE_LAUNCHER),
    `the exec list does not name the probe launcher: ${serverExecs}`,
  );
  for (
    const other of [
      `${repoRoot}/infra/server-exec/git.mjs`,
      `${repoRoot}/infra/server-exec/draft-systemd.mjs`,
      "/usr/bin/stat",
    ]
  ) {
    assert(serverExecs.includes(other), `the exec list lost ${other}`);
  }
  for (const path of serverExecs) {
    assert((await Deno.stat(path)).isFile, path);
  }
  assert(
    script.includes(
      'for path in "${server_execs[@]}"; do\n  boundary_arguments+=(--exec "$path")\ndone',
    ),
    "the exec list does not reach the boundary",
  );
  assert(
    script.includes(
      '"$boundary" "${boundary_arguments[@]}" -- \\\n  "$node_binary"',
    ),
    "the server does not start inside the boundary",
  );
});
