import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  readWorkerConfig,
  readWorkerLaunchPermissions,
} from "../../apps/worker/src/config.ts";
import process from "node:process";
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = {
  BAKERY_SERVER_URL: "http://127.0.0.1:8000",
  BAKERY_WORKER_STATE_DIR: "/tmp/bakery-worker-state",
  BAKERY_WORKER_CAPABILITIES: "git",
  HOME: "/home/bakery",
};

function harnessEnv(
  overrides: Record<string, string>,
): Record<string, string> {
  return { ...base, BAKERY_CODEX_HARNESS: "1", ...overrides };
}

test("the codex harness time limit rejects values below 1s and above 1h", () => {
  for (const invalid of ["999", "0", "-1000", "3600001", "86400000"]) {
    assertThrows(
      () =>
        readWorkerConfig(
          harnessEnv({
            BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/bakery-repo",
            BAKERY_CODEX_HARNESS_TIME_LIMIT_MS: invalid,
          }),
        ),
      Error,
      "BAKERY_CODEX_HARNESS_TIME_LIMIT_MS_INVALID",
      `expected ${invalid} to be rejected`,
    );
  }
});

test("the codex harness time limit accepts the exact bounds and rejects non-integers", () => {
  for (const valid of ["1000", "3600000"]) {
    const config = readWorkerConfig(
      harnessEnv({
        BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/bakery-repo",
        BAKERY_CODEX_HARNESS_TIME_LIMIT_MS: valid,
      }),
    );
    assert(config.codexHarness !== undefined);
    assert(config.codexHarness.timeLimitMs === Number.parseInt(valid, 10));
  }
  for (const malformed of ["abc", "1.5", "1e4"]) {
    assertThrows(
      () =>
        readWorkerConfig(
          harnessEnv({
            BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/bakery-repo",
            BAKERY_CODEX_HARNESS_TIME_LIMIT_MS: malformed,
          }),
        ),
      Error,
      "BAKERY_CODEX_HARNESS_TIME_LIMIT_MS_INVALID",
    );
  }
});

test("every coding harness defaults to 30 minutes and its variable overrides it", () => {
  const env = Object.fromEntries(
    ["CLAUDE", "CODEX", "PI"].flatMap((prefix) => [
      [`BAKERY_${prefix}_HARNESS`, "1"],
      [`BAKERY_${prefix}_HARNESS_REPOSITORY`, "/tmp/bakery-repo"],
    ]),
  );
  assertEquals(
    readWorkerConfig({ ...base, ...env }).codingHarnesses?.map((harness) =>
      harness.timeLimitMs
    ),
    [1_800_000, 1_800_000, 1_800_000],
  );
  assertEquals(
    readWorkerConfig({
      ...base,
      ...env,
      BAKERY_PI_HARNESS_TIME_LIMIT_MS: "5000",
    }).codingHarnesses?.map((harness) => harness.timeLimitMs),
    [1_800_000, 1_800_000, 5_000],
  );
});

test("Codex permissions include helper files beside PATH and configured symlink executables", () => {
  const root = mkdtempSync(join(tmpdir(), "worker-codex-paths-"));
  try {
    const binOne = join(root, "bin-one");
    const binTwo = join(root, "bin-two");
    const releaseBin = join(root, "release", "bin");
    mkdirSync(binOne);
    mkdirSync(binTwo);
    mkdirSync(releaseBin, { recursive: true });
    writeFileSync(join(binOne, "codex"), "codex", { mode: 0o755 });
    writeFileSync(join(binTwo, "codex"), "codex", { mode: 0o755 });
    writeFileSync(join(releaseBin, "codex"), "codex", { mode: 0o755 });
    symlinkSync(join(releaseBin, "codex"), join(binOne, "configured-codex"));

    const detected = readWorkerLaunchPermissions({
      ...base,
      BAKERY_WORKER_AGENT_WORKSPACE: "/tmp/workspace",
      PATH: `${binOne}:${binTwo}`,
    }, "/tmp/bakery-root");
    for (const bin of [binOne, binTwo]) {
      for (
        const path of [
          join(bin, "codex-code-mode-host"),
          join(bin, "../codex-path"),
          join(bin, "../codex-resources"),
        ]
      ) assert(detected.read.includes(path), `read permission for ${path}`);
    }

    const configured = readWorkerLaunchPermissions({
      ...base,
      BAKERY_CODEX_HARNESS: "1",
      BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/repo",
      BAKERY_CODEX_HARNESS_EXECUTABLE: join(binOne, "configured-codex"),
      PATH: binOne,
    }, "/tmp/bakery-root");
    for (
      const path of [
        join(binOne, "codex-code-mode-host"),
        join(binOne, "../codex-path"),
        join(binOne, "../codex-resources"),
        join(releaseBin, "codex"),
        join(releaseBin, "codex-code-mode-host"),
        join(releaseBin, "../codex-path"),
        join(releaseBin, "../codex-resources"),
      ]
    ) assert(configured.read.includes(path), `read permission for ${path}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the codex harness repository is required when the flag is enabled and forbidden without it", () => {
  assertThrows(
    () => readWorkerConfig(harnessEnv({})),
    Error,
    "BAKERY_CODEX_HARNESS_REPOSITORY_INVALID",
  );
  assertThrows(
    () =>
      readWorkerConfig({
        ...base,
        BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/bakery-repo",
      }),
    Error,
    "BAKERY_CODEX_HARNESS_REPOSITORY_WITHOUT_ENABLE",
  );
  assert(
    readWorkerConfig({ ...base }).codexHarness === undefined,
    "the flag off must leave the codex harness disabled",
  );
});

test("two enabled harnesses are both configured", () => {
  const env = {
    ...base,
    BAKERY_PI_HARNESS: "1",
    BAKERY_PI_HARNESS_REPOSITORY: "/tmp/pi-repo",
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/claude-repo",
    BAKERY_CODEX_HARNESS: "1",
    BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/codex-repo",
  };
  const config = readWorkerConfig(env);
  assertEquals(
    config.codingHarnesses?.map((
      harness,
    ) => [harness.name, harness.repository]),
    [
      ["claude", "/tmp/claude-repo"],
      ["codex", "/tmp/codex-repo"],
      ["pi", "/tmp/pi-repo"],
    ],
  );
  assertEquals(config.codingHarness?.name, "claude");
  assertEquals(config.codexHarness?.repository, "/tmp/codex-repo");
  assertEquals(config.claudeAuthSourceDir, "/home/bakery/.claude");
  assertEquals(config.codexAuthSourceDir, "/home/bakery/.codex");
  assertEquals(config.capabilities, [
    "git",
    "tool-gateway",
    "harness:claude_code",
    "harness:codex",
    "harness:pi",
  ]);
  const permissions = readWorkerLaunchPermissions(env, "/srv/bakery");
  for (
    const path of [
      "/tmp/claude-repo",
      "/tmp/codex-repo",
      "/tmp/pi-repo",
      "/home/bakery/.claude",
      "/home/bakery/.codex",
      "/home/bakery/.pi/agent",
    ]
  ) {
    assert(permissions.read.includes(path), `read permission for ${path}`);
  }
  for (const path of ["/tmp/claude-repo", "/tmp/codex-repo", "/tmp/pi-repo"]) {
    assert(permissions.write.includes(path), `write permission for ${path}`);
  }
  for (const executable of ["claude", "codex", "pi"]) {
    assert(permissions.run.includes(executable), `run ${executable}`);
  }
});

test("the generic Claude harness keys use the shared defaults", () => {
  const config = readWorkerConfig({
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/claude-repo",
  });
  assertEquals(config.codingHarness?.name, "claude");
  assertEquals(config.codingHarness?.repository, "/tmp/claude-repo");
  assertEquals(config.codingHarness?.executable, "claude");
  assertEquals(config.codexHarness, undefined);
});

test("Claude harness permissions include its repository, state, executable, and auth source", () => {
  const permissions = readWorkerLaunchPermissions(
    {
      ...base,
      BAKERY_CLAUDE_HARNESS: "1",
      BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/claude-repo",
    },
    "/tmp/bakery-root",
  );
  assert(permissions.read.includes("/tmp/claude-repo"));
  assert(permissions.read.includes("/home/bakery/.claude"));
  assert(permissions.write.includes("/tmp/claude-repo"));
  assert(permissions.write.includes("/tmp/bakery-worker-state"));
  assert(permissions.run.includes("claude"));
  assertEquals(permissions.run, [
    process.execPath,
    "/usr/bin/bwrap",
    "/usr/bin/ldd",
    "/usr/bin/kill",
    "/usr/bin/flock",
    "/usr/bin/df",
    "/usr/bin/setsid",
    "/usr/bin/git",
    "claude",
    ...(process.platform === "linux" ? ["/usr/bin/script"] : []),
  ]);
  assert(permissions.read.includes("/usr/bin/setsid"));
  const disabled = readWorkerLaunchPermissions(base, "/tmp/bakery-root");
  assert(!disabled.read.includes("/home/bakery/.claude"));
  assertEquals(disabled.run, [
    process.execPath,
    "/usr/bin/bwrap",
    "/usr/bin/ldd",
    "/usr/bin/kill",
    "/usr/bin/flock",
    "/usr/bin/df",
  ]);
  assert(!disabled.read.includes("/usr/bin/setsid"));
});

test("Pi harness keys use shared defaults and include the agent source", () => {
  const config = readWorkerConfig({
    ...base,
    BAKERY_PI_HARNESS: "1",
    BAKERY_PI_HARNESS_REPOSITORY: "/tmp/pi-repo",
    PI_CODING_AGENT_DIR: "/tmp/pi-agent",
  });
  assertEquals(config.codingHarness?.name, "pi");
  assertEquals(config.codingHarness?.repository, "/tmp/pi-repo");
  assertEquals(config.codingHarness?.executable, "pi");
  assertEquals(config.codexHarness, undefined);

  const permissions = readWorkerLaunchPermissions(
    {
      ...base,
      BAKERY_PI_HARNESS: "1",
      BAKERY_PI_HARNESS_REPOSITORY: "/tmp/pi-repo",
      PI_CODING_AGENT_DIR: "/tmp/pi-agent",
    },
    "/tmp/bakery-root",
  );
  assert(permissions.read.includes("/tmp/pi-repo"));
  assert(permissions.read.includes("/tmp/pi-agent"));
  assert(permissions.write.includes("/tmp/pi-repo"));
  assert(permissions.write.includes("/tmp/bakery-worker-state"));
  assert(permissions.run.includes("pi"));
});

test("the harness config parses model and effort selectors", () => {
  const config = readWorkerConfig({
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/claude-repo",
    BAKERY_CLAUDE_HARNESS_MODEL: "claude-opus-5-5",
    BAKERY_CLAUDE_HARNESS_EFFORT: "ultracode",
  });
  assertEquals(config.codingHarness?.model, "claude-opus-5-5");
  assertEquals(config.codingHarness?.effort, "ultracode");

  const piConfig = readWorkerConfig({
    ...base,
    BAKERY_PI_HARNESS: "1",
    BAKERY_PI_HARNESS_REPOSITORY: "/tmp/pi-repo",
    BAKERY_PI_HARNESS_MODEL: "openai/gpt-6-luna",
    BAKERY_PI_HARNESS_EFFORT: "high",
  });
  assertEquals(piConfig.codingHarness?.model, "openai/gpt-6-luna");
  assertEquals(piConfig.codingHarness?.effort, "high");
});

test("the harness config rejects malformed model and effort selectors", () => {
  assertThrows(
    () =>
      readWorkerConfig({
        ...base,
        BAKERY_CLAUDE_HARNESS: "1",
        BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/claude-repo",
        BAKERY_CLAUDE_HARNESS_MODEL: "bad model with spaces",
      }),
    Error,
    "BAKERY_CLAUDE_HARNESS_MODEL_INVALID",
  );
  assertThrows(
    () =>
      readWorkerConfig({
        ...base,
        BAKERY_PI_HARNESS: "1",
        BAKERY_PI_HARNESS_REPOSITORY: "/tmp/pi-repo",
        BAKERY_PI_HARNESS_EFFORT: "$(rm -rf /)",
      }),
    Error,
    "BAKERY_PI_HARNESS_EFFORT_INVALID",
  );
});

test("Codex auth source resolves BAKERY_CODEX_AUTH_SOURCE_DIR, then CODEX_HOME, then HOME/.codex, and reaches the grants (#418)", () => {
  const codex = harnessEnv({ BAKERY_CODEX_HARNESS_REPOSITORY: "/tmp/repo" });
  assertEquals(
    readWorkerConfig(codex).codexAuthSourceDir,
    "/home/bakery/.codex",
  );
  const withCodexHome = { ...codex, CODEX_HOME: "/srv/codex-home" };
  assertEquals(
    readWorkerConfig(withCodexHome).codexAuthSourceDir,
    "/srv/codex-home",
  );
  const explicit = {
    ...withCodexHome,
    BAKERY_CODEX_AUTH_SOURCE_DIR: "/srv/codex-auth",
  };
  assertEquals(
    readWorkerConfig(explicit).codexAuthSourceDir,
    "/srv/codex-auth",
  );
  const grants = readWorkerLaunchPermissions(explicit, "/tmp/bakery-root");
  assert(grants.read.includes("/srv/codex-auth"));
  assert(!grants.read.includes("/srv/codex-home"));
  assert(!grants.read.includes("/home/bakery/.codex"));
  assertEquals(
    readWorkerLaunchPermissions(codex, "/tmp/bakery-root").read.includes(
      "/home/bakery/.codex",
    ),
    true,
  );
  // Another harness, or none, never resolves a Codex auth source.
  assertEquals(readWorkerConfig({ ...base }).codexAuthSourceDir, undefined);
  // No source and no HOME fails closed at launch.
  const { HOME: _home, ...noHome } = codex;
  assertThrows(
    () => readWorkerConfig(noHome),
    Error,
    "HOME_REQUIRED_FOR_CODEX_HARNESS",
  );
});
