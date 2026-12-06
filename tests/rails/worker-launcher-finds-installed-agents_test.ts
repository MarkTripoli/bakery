import { assert, assertEquals, assertMatch } from "@std/assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createStackServices } from "../../scripts/run-stack.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";

const WORKER_ROOT = new URL("../../apps/worker/", import.meta.url).pathname;
const REPOSITORY_ROOT = new URL("../../", import.meta.url).pathname;

async function program(path: string, body: string): Promise<void> {
  await Deno.writeTextFile(path, body);
  await Deno.chmod(path, 0o755);
}

type Plan = { netAllow: string; argv: string[] };

function launchPlan(env: Record<string, string>): Plan {
  const output = spawnSync("/usr/bin/bash", [
    "scripts/run-worker.sh",
    "--print-plan",
  ], { cwd: WORKER_ROOT, env, encoding: "utf8" });
  assertEquals(output.status, 0, output.stderr);
  const [first, ...argv] = output.stdout.trimEnd().split("\n");
  assertMatch(first!, /^BAKERY_WORKER_NET_ALLOW=/);
  return { netAllow: first!.slice("BAKERY_WORKER_NET_ALLOW=".length), argv };
}

function mounts(plan: Plan, flag: "--ro" | "--rw"): string[] {
  return plan.argv.flatMap((argument, index) =>
    plan.argv[index - 1] === flag ? [argument] : []
  );
}

const nodeDirectory = new URL(".", `file://${Deno.execPath()}`).pathname;

Deno.test("a Claude worker's boundary lets it serve its tool gateway and run its judge", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-worker-grants-" });
  try {
    const agents = join(base, "agents");
    const auth = join(base, "auth");
    for (const directory of [agents, auth]) {
      await Deno.mkdir(directory);
    }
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
      PATH: `${nodeDirectory}:${agents}:/usr/bin:/bin`,
      HOME: base,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: state,
      BAKERY_WORKER_CAPABILITIES: "git,model",
      BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
      BAKERY_CLAUDE_AUTH_SOURCE_DIR: auth,
    };
    const plan = launchPlan(environment);
    const child = join(state, "claude-child.ts");
    await Deno.writeTextFile(
      child,
      (await Deno.readTextFile(
        join(REPOSITORY_ROOT, "tests/helpers/worker-launch-claude.child.ts"),
      )).replaceAll('"../../', `"${REPOSITORY_ROOT}`),
    );
    const [launcher, ...rest] = plan.argv;
    const output = spawnSync(
      launcher!,
      [...rest.slice(0, -1), child, state, auth],
      {
        cwd: WORKER_ROOT,
        env: { ...environment, BAKERY_WORKER_NET_ALLOW: plan.netAllow },
        encoding: "utf8",
      },
    );
    assertEquals(output.status, 0, output.stderr);
    assertEquals(output.stdout.trim().split("\n"), [
      "TOOL_GATEWAY_LISTENED",
      JSON.stringify({ kind: "failed", reason: "claude exited with code 7" }),
    ]);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

Deno.test("run-worker.sh starts the worker able to see each installed agent", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-worker-launch-" });
  try {
    const agents = join(base, "agents");
    const versions = join(base, "versions");
    for (const directory of [agents, versions]) {
      await Deno.mkdir(directory);
    }
    await program(join(versions, "claude-2.1.50"), "#!/bin/sh\nexit 0\n");
    const link = await new Deno.Command("/usr/bin/ln", {
      args: ["-s", join(versions, "claude-2.1.50"), join(agents, "claude")],
    }).output();
    assertEquals(link.code, 0);
    await program(join(agents, "codex"), "#!/bin/sh\nexit 0\n");
    const plan = launchPlan({
      PATH: `${nodeDirectory}:${join(base, "absent")}:${agents}:/usr/bin:/bin`,
      HOME: base,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(base, "state"),
      BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
      BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
    });
    const visible = mounts(plan, "--ro");
    for (const path of [join(agents, "claude"), join(agents, "codex")]) {
      assert(visible.includes(path), `${path} is not bound into the boundary`);
    }
    assert(!visible.includes(join(base, "absent")));
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

Deno.test("the root stack's worker installs the named MCP programs it may run", async () => {
  const base = await Deno.makeTempDir({ prefix: "bakery-stack-stdio-" });
  try {
    const source = "#!/bin/sh\nexit 0\n";
    const named = join(base, "named-server");
    await program(named, source);
    const digest = createHash("sha256").update(source).digest("hex");
    const state = join(base, "state");
    const worker = createStackServices({
      mode: "dev",
      root: REPOSITORY_ROOT,
      inherited: {
        PATH: `${nodeDirectory}:/usr/bin:/bin`,
        HOME: base,
        BAKERY_WORKER_PROFILE: "worker",
        BAKERY_WORKER_STATE_DIR: state,
        BAKERY_WORKER_MCP_STDIO_ALLOWLIST: digest,
        BAKERY_WORKER_MCP_STDIO_PROGRAMS: named,
      },
    }).find((service) => service.cwd.endsWith("apps/worker"))!;
    const output = spawnSync(worker.command, [...worker.args], {
      cwd: worker.cwd,
      env: worker.env,
      encoding: "utf8",
    });
    assertEquals(output.status, 1, output.stderr);
    assertEquals(
      await Deno.readTextFile(join(state, "mcp-stdio", digest, "server")),
      source,
    );
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
