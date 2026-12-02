import { assertEquals } from "@std/assert";
import { join } from "node:path";
import { denoCacheDirectory } from "../helpers/deno-cache-directory.ts";

const WORKER_ROOT = new URL("../../apps/worker/", import.meta.url).pathname;

const STOP_BEFORE_THE_WORKER_STARTS = `#!/usr/bin/env bash
if [[ "\${@: -1}" == "src/main.ts" ]]; then
  printf '%s\\n' "$@"
  exit 0
fi
exec "$REAL_DENO" "$@"
`;

async function program(path: string, body: string): Promise<void> {
  await Deno.writeTextFile(path, body);
  await Deno.chmod(path, 0o755);
}

function granted(launch: string[], permission: string): string[] {
  const flag = `--allow-${permission}=`;
  const argument = launch.find((line) => line.startsWith(flag));
  return argument?.slice(flag.length).split(",") ?? [];
}

Deno.test("run-worker.sh starts the worker able to run each installed agent", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-worker-launch-" });
  try {
    const shim = join(base, "shim");
    const agents = join(base, "agents");
    const versions = join(base, "versions");
    for (const directory of [shim, agents, versions]) {
      await Deno.mkdir(directory);
    }
    await program(join(shim, "deno"), STOP_BEFORE_THE_WORKER_STARTS);
    await program(join(versions, "claude-2.1.50"), "#!/bin/sh\nexit 0\n");
    const link = await new Deno.Command("/usr/bin/ln", {
      args: ["-s", join(versions, "claude-2.1.50"), join(agents, "claude")],
    }).output();
    assertEquals(link.code, 0);
    await program(join(agents, "codex"), "#!/bin/sh\nexit 0\n");
    const output = await new Deno.Command("/usr/bin/bash", {
      args: ["scripts/run-worker.sh"],
      cwd: WORKER_ROOT,
      clearEnv: true,
      env: {
        PATH: `${shim}:${join(base, "absent")}:${agents}:/usr/bin:/bin`,
        HOME: base,
        DENO_DIR: await denoCacheDirectory(),
        REAL_DENO: Deno.execPath(),
        BAKERY_SERVER_URL: "http://127.0.0.1:8000",
        BAKERY_WORKER_STATE_DIR: join(base, "state"),
        BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
        BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
      },
    }).output();
    assertEquals(output.code, 0, new TextDecoder().decode(output.stderr));
    const launch = new TextDecoder().decode(output.stdout).split("\n");
    assertEquals(
      granted(launch, "run").filter((entry) =>
        entry === "claude" || entry === "codex" || entry === "pi"
      ),
      ["claude", "codex"],
    );
    assertEquals(
      [join(agents, "claude"), join(agents, "codex")].every((path) =>
        granted(launch, "read").includes(path)
      ),
      true,
    );
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
