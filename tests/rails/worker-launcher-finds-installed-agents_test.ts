import { assert, assertEquals } from "@std/assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createStackServices } from "../../scripts/run-stack.ts";
import { denoCacheDirectory } from "../helpers/deno-cache-directory.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";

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

async function launchArguments(
  env: Record<string, string>,
): Promise<string[]> {
  const output = await new Deno.Command("/usr/bin/bash", {
    args: ["scripts/run-worker.sh"],
    cwd: WORKER_ROOT,
    clearEnv: true,
    env,
  }).output();
  assertEquals(output.code, 0, new TextDecoder().decode(output.stderr));
  return new TextDecoder().decode(output.stdout).trimEnd().split("\n");
}

function granted(launch: string[], permission: string): string[] {
  const flag = `--allow-${permission}=`;
  const argument = launch.find((line) => line.startsWith(flag));
  return argument?.slice(flag.length).split(",") ?? [];
}

Deno.test("a Claude worker's launch grants let it serve its tool gateway and run its judge", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-worker-grants-" });
  try {
    const shim = join(base, "shim");
    const agents = join(base, "agents");
    const auth = join(base, "auth");
    for (const directory of [shim, agents, auth]) {
      await Deno.mkdir(directory);
    }
    await program(join(shim, "deno"), STOP_BEFORE_THE_WORKER_STARTS);
    await program(
      join(agents, "claude"),
      `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\ncat >/dev/null\nexit 7\n`,
    );
    await Deno.writeTextFile(
      join(auth, ".credentials.json"),
      SYNTHETIC_CLAUDE_CREDENTIALS,
    );
    const state = join(base, "state");
    const environment = {
      PATH: `${shim}:${agents}:/usr/bin:/bin`,
      HOME: base,
      DENO_DIR: await denoCacheDirectory(),
      REAL_DENO: Deno.execPath(),
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: state,
      BAKERY_WORKER_CAPABILITIES: "git,model",
      BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
      BAKERY_CLAUDE_AUTH_SOURCE_DIR: auth,
    };
    const launch = await launchArguments(environment);
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        launch[0]!,
        "--config=deno.json",
        ...launch.slice(1, -1),
        "../../tests/helpers/worker-launch-claude.child.ts",
        state,
        auth,
      ],
      cwd: WORKER_ROOT,
      clearEnv: true,
      env: environment,
    }).output();
    assertEquals(output.code, 0, new TextDecoder().decode(output.stderr));
    assertEquals(new TextDecoder().decode(output.stdout).trim().split("\n"), [
      "TOOL_GATEWAY_LISTENED",
      JSON.stringify({ kind: "failed", reason: "claude exited with code 7" }),
    ]);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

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
    const launch = await launchArguments({
      PATH: `${shim}:${join(base, "absent")}:${agents}:/usr/bin:/bin`,
      HOME: base,
      DENO_DIR: await denoCacheDirectory(),
      REAL_DENO: Deno.execPath(),
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(base, "state"),
      BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
      BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
    });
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

Deno.test("the root stack's worker installs the named MCP programs it may run", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-stack-stdio-" });
  try {
    const shim = join(base, "shim");
    await Deno.mkdir(shim);
    await program(
      join(shim, "deno"),
      STOP_BEFORE_THE_WORKER_STARTS.replace(
        'exec "$REAL_DENO"',
        () => `exec '${Deno.execPath()}'`,
      ),
    );
    const source = "#!/bin/sh\nexit 0\n";
    const named = join(base, "named-server");
    await program(named, source);
    const digest = createHash("sha256").update(source).digest("hex");
    const state = join(base, "state");
    const root = new URL("../../", import.meta.url).pathname;
    const worker = createStackServices({
      mode: "dev",
      root,
      inherited: {
        PATH: `${shim}:/usr/bin:/bin`,
        HOME: base,
        DENO_DIR: await denoCacheDirectory(),
        BAKERY_WORKER_PROFILE: "worker",
        BAKERY_WORKER_STATE_DIR: state,
        BAKERY_WORKER_MCP_STDIO_ALLOWLIST: digest,
        BAKERY_WORKER_MCP_STDIO_PROGRAMS: named,
      },
    }).find((service) => service.cwd.endsWith("apps/worker"))!;
    const output = await new Deno.Command(worker.command, {
      args: [...worker.args],
      cwd: worker.cwd,
      clearEnv: worker.clearEnv,
      env: worker.env,
    }).output();
    assertEquals(output.code, 0, new TextDecoder().decode(output.stderr));
    const launch = new TextDecoder().decode(output.stdout).trimEnd()
      .split("\n");
    const installed = join(state, "mcp-stdio", digest, "server");
    assertEquals(await Deno.readTextFile(installed), source);
    assert(granted(launch, "run").includes(installed));
    assertEquals(launch.at(-1), "src/main.ts");
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
