import { assertEquals } from "@std/assert";
import { dirname, join } from "node:path";
import {
  nodePackageToolReadPaths,
  readWorkerConfig,
  readWorkerLaunchPermissions,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../../apps/worker/src/config.ts";
import { denoCacheDirectory } from "../helpers/deno-cache-directory.ts";
import { writeFileSync, chmodSync, rmSync, mkdtempSync } from "node:fs";
import process from "node:process";
import { tmpdir } from "node:os";

const WORKSPACE = "/var/lib/bakery-worker/workspace";

function binDirectoryWith(programs: readonly string[]): string {
  const directory = mkdtempSync(join(tmpdir(), "bakery-agent-path-"));
  for (const program of programs) {
    const path = join(directory, program);
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    chmodSync(path, 0o755);
  }
  return directory;
}

function linkedWorker(
  path: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_STATE_DIR: "/tmp/bakery-worker-agents-test-state",
    BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
    BAKERY_WORKER_AGENT_WORKSPACE: WORKSPACE,
    HOME: "/tmp/bakery-worker-agents-test-home",
    PATH: path,
    ...extra,
  };
}

Deno.test("the agent workspace setting is in the worker env allow-list", () => {
  const names: readonly string[] = WORKER_RUNTIME_ENVIRONMENT_NAMES;
  assertEquals(names.includes("BAKERY_WORKER_AGENT_WORKSPACE"), true);
});

Deno.test("a linked worker enables every supported agent it finds installed", () => {
  const bin = binDirectoryWith(["claude", "codex", "pi"]);
  try {
    const config = readWorkerConfig(linkedWorker(`/nowhere:${bin}`));
    assertEquals(
      config.codingHarnesses?.map((harness) => [
        harness.name,
        harness.executable,
        harness.repository,
      ]),
      [
        ["claude", "claude", WORKSPACE],
        ["codex", "codex", WORKSPACE],
        ["pi", "pi", WORKSPACE],
      ],
    );
    for (
      const capability of [
        "harness:claude_code",
        "harness:codex",
        "harness:pi",
        "tool-gateway",
      ]
    ) {
      assertEquals(config.capabilities.includes(capability), true, capability);
    }
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("the worker launch may read and run each installed agent", () => {
  const bin = binDirectoryWith(["claude"]);
  try {
    const permissions = readWorkerLaunchPermissions(
      linkedWorker(bin),
      process.cwd(),
    );
    assertEquals(permissions.read.includes(join(bin, "claude")), true);
    assertEquals(permissions.read.includes(WORKSPACE), true);
    assertEquals(permissions.write.includes(WORKSPACE), true);
    assertEquals(
      permissions.run.some((entry) => entry.endsWith("claude")),
      true,
    );
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("repository checks can read the package tools that ship with node", () => {
  const bin = binDirectoryWith([]);
  try {
    const permissions = readWorkerLaunchPermissions(
      linkedWorker(bin),
      process.cwd(),
    );
    const prefix = dirname(dirname(process.execPath));
    assertEquals(permissions.read.includes(join(prefix, "bin")), true);
    assertEquals(
      permissions.read.includes(join(prefix, "lib", "node_modules")),
      true,
    );
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("a node installed straight into the home folder opens nothing more", () => {
  const home = "/home/builder";
  assertEquals(nodePackageToolReadPaths("/home/builder/bin/node", home), []);
  assertEquals(
    nodePackageToolReadPaths("/home/builder/.local/bin/node", home),
    [],
  );
  assertEquals(
    nodePackageToolReadPaths("/home/builder/tools/node-24/bin/node", home),
    [
      "/home/builder/tools/node-24/bin",
      "/home/builder/tools/node-24/lib/node_modules",
    ],
  );
});

Deno.test("an agent that is not installed stays off", () => {
  const bin = binDirectoryWith(["codex"]);
  try {
    const config = readWorkerConfig(linkedWorker(bin));
    assertEquals(config.codingHarnesses?.map((harness) => harness.name), [
      "codex",
    ]);
    assertEquals(config.capabilities.includes("tool-gateway"), false);
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("a file that cannot run is not an installed agent", () => {
  const bin = binDirectoryWith([]);
  writeFileSync(join(bin, "codex"), "not a program");
  chmodSync(join(bin, "codex"), 0o644);
  try {
    const config = readWorkerConfig(linkedWorker(bin));
    assertEquals(config.codingHarnesses, undefined);
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("a worker reading its own process environment finds installed agents", async () => {
  const bin = binDirectoryWith(["claude", "codex"]);
  const script = join(bin, "read-own-environment.ts");
  const module = new URL("../../apps/worker/src/config.ts", import.meta.url);
  writeFileSync(
    script,
    `import { readWorkerConfig } from "${module.href}";
console.log(JSON.stringify(
  readWorkerConfig().codingHarnesses?.map((harness) => harness.name) ?? [],
));
`,
  );
  const environment = linkedWorker(bin);
  environment.DENO_DIR = await denoCacheDirectory();
  try {
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--no-prompt",
        "--no-lock",
        "--allow-env",
        "--allow-read",
        "--config",
        new URL("../../deno.json", import.meta.url).pathname,
        script,
      ],
      clearEnv: true,
      env: environment,
    }).output();
    assertEquals(
      output.code,
      0,
      new TextDecoder().decode(output.stderr),
    );
    assertEquals(JSON.parse(new TextDecoder().decode(output.stdout)), [
      "claude",
      "codex",
    ]);
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("a per-machine agent choice wins over what is installed", () => {
  const bin = binDirectoryWith(["claude", "codex"]);
  try {
    const config = readWorkerConfig(linkedWorker(bin, {
      BAKERY_CODEX_HARNESS: "0",
      BAKERY_CLAUDE_HARNESS: "1",
      BAKERY_CLAUDE_HARNESS_REPOSITORY: "/srv/claude-checkout",
      BAKERY_CLAUDE_HARNESS_EXECUTABLE: "/opt/claude/bin/claude",
    }));
    assertEquals(
      config.codingHarnesses?.map((harness) => [
        harness.name,
        harness.executable,
        harness.repository,
      ]),
      [["claude", "/opt/claude/bin/claude", "/srv/claude-checkout"]],
    );
  } finally {
    rmSync(bin, { recursive: true });
  }
});

Deno.test("a worker without an agent workspace looks for no agents", () => {
  const bin = binDirectoryWith(["claude", "codex"]);
  try {
    const env = linkedWorker(bin);
    delete env.BAKERY_WORKER_AGENT_WORKSPACE;
    const config = readWorkerConfig(env);
    assertEquals(config.codingHarnesses, undefined);
  } finally {
    rmSync(bin, { recursive: true });
  }
});
