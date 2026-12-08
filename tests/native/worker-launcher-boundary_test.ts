import { assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { nodeDirectory } from "../helpers/node-directory.ts";
import { createStackServices } from "../../scripts/run-stack.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import {
  launchPlan,
  program,
  REPOSITORY_ROOT,
  WORKER_ROOT,
} from "../helpers/worker-launch-plan.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { test } from "node:test";

test("a Claude worker's boundary lets it serve its tool gateway and run its judge", async () => {
  const base = await makeTempDir({ prefix: "bakery-worker-grants-" });
  try {
    const agents = join(base, "agents");
    const auth = join(base, "auth");
    for (const directory of [agents, auth]) {
      await mkdir(directory);
    }
    await program(
      join(agents, "claude"),
      `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\ncat >/dev/null\nexit 7\n`,
    );
    await writeFile(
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
    await writeFile(
      child,
      (await readFile(
        join(REPOSITORY_ROOT, "tests/helpers/worker-launch-claude.child.ts"),
        "utf8",
      )).replaceAll('"../../', `"${REPOSITORY_ROOT}`),
    );
    const [launcher, ...rest] = plan.argv;
    const output = spawnSync(
      launcher!,
      [...rest.slice(0, -1), child, state, auth],
      {
        cwd: WORKER_ROOT,
        env: {
          ...environment,
          BAKERY_WORKER_NET_ALLOW: plan.netAllow,
          BAKERY_WORKER_RUN_ALLOW: plan.runAllow,
        },
        encoding: "utf8",
      },
    );
    assertEquals(output.status, 0, output.stderr);
    assertEquals(output.stdout.trim().split("\n"), [
      "TOOL_GATEWAY_LISTENED",
      JSON.stringify({ kind: "failed", reason: "claude exited with code 7" }),
    ]);
  } finally {
    await rm(base, { recursive: true });
  }
});

test("the root stack's worker installs the named MCP programs it may run", async () => {
  const base = await makeTempDir({ prefix: "bakery-stack-stdio-" });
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
      await readFile(join(state, "mcp-stdio", digest, "server"), "utf8"),
      source,
    );
  } finally {
    await rm(base, { recursive: true });
  }
});
