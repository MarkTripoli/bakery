import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installStdioPrograms,
  parseStdioAllowlist,
  pinStdioCommand,
  STDIO_SANDBOX_COMMAND,
  stdioInstalledCopy,
  stdioIsolation,
  StdioLaunchSpecSchema,
  StdioMcpError,
  stdioSandboxArguments,
} from "../../apps/worker/src/stdio-mcp.ts";
import {
  readWorkerConfig,
  readWorkerLaunchPermissions,
} from "../../apps/worker/src/config.ts";
import { test } from "node:test";
import process from "node:process";

const DIGEST = "a".repeat(64);

test("a stdio launch pins an absolute command, plain arguments and a digest", () => {
  const spec = StdioLaunchSpecSchema.parse({
    command: "/usr/local/bin/mcp-files",
    artifactDigest: DIGEST,
  });
  assertEquals(spec.args, []);
  for (
    const bad of [
      { command: "mcp-files", artifactDigest: DIGEST },
      { command: "/usr/../bin/sh", artifactDigest: DIGEST },
      { command: "/bin/sh", artifactDigest: "ABC" },
      { command: "/bin/sh", args: ["a\0b"], artifactDigest: DIGEST },
      { command: "/bin/sh", artifactDigest: DIGEST, shell: true },
    ]
  ) {
    assert(!StdioLaunchSpecSchema.safeParse(bad).success, JSON.stringify(bad));
  }
});

test("only an exact allowlisted digest runs outside the sandbox", () => {
  assertEquals(stdioIsolation({ artifactDigest: DIGEST }, []), "sandbox");
  assertEquals(
    stdioIsolation({ artifactDigest: DIGEST }, ["b".repeat(64)]),
    "sandbox",
  );
  assertEquals(
    stdioIsolation({ artifactDigest: DIGEST }, [DIGEST]),
    "allowlisted",
  );
  assertEquals(parseStdioAllowlist(undefined), []);
  assertEquals(parseStdioAllowlist(` ${DIGEST}, ${DIGEST} ,`), [DIGEST]);
  assertThrows(
    () => parseStdioAllowlist("*"),
    Error,
    "BAKERY_WORKER_MCP_STDIO_ALLOWLIST_INVALID",
  );
});

function withEnv<T>(values: Record<string, string>, fn: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const name of Object.keys(values)) {
    previous.set(name, process.env[name]);
  }
  try {
    for (const [name, value] of Object.entries(values)) {
      process.env[name] = value;
    }
    return fn();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("the worker reads its stdio allowlist from BAKERY_WORKER_MCP_STDIO_ALLOWLIST", () => {
  const base = {
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_STATE_DIR: "/tmp/bakery-441-stdio-allowlist-state",
    BAKERY_WORKER_CAPABILITIES: "git",
  };
  assertEquals(
    withEnv(
      { ...base, BAKERY_WORKER_MCP_STDIO_ALLOWLIST: DIGEST },
      () => readWorkerConfig().mcpStdioAllowlist,
    ),
    [DIGEST],
  );
  assertThrows(
    () =>
      withEnv(
        { ...base, BAKERY_WORKER_MCP_STDIO_ALLOWLIST: "/usr/bin/node" },
        () => readWorkerConfig(),
      ),
    Error,
    "BAKERY_WORKER_MCP_STDIO_ALLOWLIST_INVALID",
  );
});

test("the T1 sandbox has no network, no host home and only the pinned copy", () => {
  const args = stdioSandboxArguments("/state/bakery-mcp-x/server", ["--flag"]);
  for (
    const flag of [
      "--unshare-user",
      "--unshare-pid",
      "--unshare-net",
      "--die-with-parent",
      "--new-session",
    ]
  ) assert(args.includes(flag), flag);
  const binds: string[] = [];
  args.forEach((arg, index) => {
    if (arg === "--bind" || arg === "--dev-bind") binds.push(args[index + 1]!);
    if (arg === "--ro-bind" || arg === "--ro-bind-try") {
      binds.push(args[index + 1]!);
    }
  });
  assertEquals(binds, [
    "/usr",
    "/etc/ld.so.cache",
    "/state/bakery-mcp-x/server",
  ]);
  assert(!args.includes("--bind"));
  assertEquals(args.slice(-3), ["--", STDIO_SANDBOX_COMMAND, "--flag"]);
});

async function pinRefusal(command: string, workDir: string): Promise<string> {
  const error = await assertRejects(
    () =>
      pinStdioCommand({ command, args: [], artifactDigest: DIGEST }, {
        allowlist: [],
        workDir,
      }),
    StdioMcpError,
  );
  return error.code;
}

test("the pinned copy refuses a device, an oversized file and a missing one", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bakery-pin-refusals-"));
  try {
    const oversized = join(workDir, "oversized");
    await writeFile(oversized, "");
    await truncate(oversized, 256 * 1024 * 1024 + 1);
    assertEquals(
      await pinRefusal("/dev/zero", workDir),
      "STDIO_MCP_COMMAND_NOT_A_FILE",
    );
    assertEquals(
      await pinRefusal(oversized, workDir),
      "STDIO_MCP_COMMAND_TOO_LARGE",
    );
    assertEquals(
      await pinRefusal(join(workDir, "absent"), workDir),
      "STDIO_MCP_COMMAND_MISSING",
    );
    assertEquals(await readdir(workDir), ["oversized"]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("the pinned copy is the checked file, byte for byte, across copy chunks", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bakery-pin-copy-"));
  try {
    const command = join(workDir, "server");
    const bytes = randomBytes(2 * 1024 * 1024 + 7);
    await writeFile(command, bytes);
    const artifactDigest = createHash("sha256").update(bytes).digest("hex");
    const pinned = await pinStdioCommand(
      { command, args: [], artifactDigest },
      { allowlist: [], workDir },
    );
    assertEquals(
      new Uint8Array(await readFile(pinned.path)),
      new Uint8Array(bytes),
    );
    assertEquals((await stat(pinned.path)).mode & 0o777, 0o500);
    assertEquals(pinned.isolation, "sandbox");
    await assertRejects(
      () =>
        pinStdioCommand({ command, args: [], artifactDigest: DIGEST }, {
          allowlist: [],
          workDir,
        }),
      StdioMcpError,
      "STDIO_MCP_ARTIFACT_MISMATCH",
    );
    await rm(pinned.directory, { recursive: true, force: true });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("the launcher installs only allowlisted programs and clears old copies", async () => {
  const base = await mkdtemp(join(tmpdir(), "bakery-stdio-install-"));
  try {
    const workDir = join(base, "mcp-stdio");
    const command = join(base, "allowed");
    const other = join(base, "other");
    await writeFile(command, "allowed program");
    await writeFile(other, "other program");
    const artifactDigest = createHash("sha256").update("allowed program")
      .digest("hex");
    const allowlist = [artifactDigest];
    await mkdir(join(workDir, "bakery-mcp-left-behind"), { recursive: true });

    await installStdioPrograms({
      programs: [command, other],
      allowlist,
      workDir,
    });

    const installed = stdioInstalledCopy(workDir, artifactDigest);
    assertEquals(await readdir(workDir), [artifactDigest]);
    assertEquals((await stat(installed)).mode & 0o777, 0o500);
    const spec = { command, args: [], artifactDigest };
    const pinned = await pinStdioCommand(spec, { allowlist, workDir });
    assertEquals(pinned.executable, installed);
    await rm(pinned.directory, { recursive: true, force: true });

    await chmod(installed, 0o600);
    await writeFile(installed, "changed on disk");
    await assertRejects(
      () => pinStdioCommand(spec, { allowlist, workDir }),
      StdioMcpError,
      "STDIO_MCP_PROGRAM_NOT_INSTALLED",
    );

    await installStdioPrograms({ programs: [], allowlist, workDir });
    await assertRejects(
      () => pinStdioCommand(spec, { allowlist, workDir }),
      StdioMcpError,
      "STDIO_MCP_PROGRAM_NOT_INSTALLED",
    );
    assertEquals(await readdir(workDir), []);

    const absent = join(base, "absent");
    await assertRejects(
      () => installStdioPrograms({ programs: [absent], allowlist, workDir }),
      Error,
      `BAKERY_WORKER_MCP_STDIO_PROGRAMS_INVALID: ${absent}`,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("the launch grants read each named program and run only its installed copy", () => {
  const env = {
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_STATE_DIR: "/var/lib/bakery-stdio-grants",
    BAKERY_WORKER_CAPABILITIES: "git",
    BAKERY_WORKER_MCP_STDIO_ALLOWLIST: DIGEST,
    BAKERY_WORKER_MCP_STDIO_PROGRAMS: " /opt/mcp/files ,",
  };
  const grants = readWorkerLaunchPermissions(env, "/workspace");
  assert(grants.read.includes("/opt/mcp/files"));
  assert(!grants.read.includes("/opt/mcp"));
  assert(!grants.write.includes("/opt/mcp/files"));
  assert(!grants.run.includes("/opt/mcp/files"));
  assert(
    grants.run.includes(
      `/var/lib/bakery-stdio-grants/mcp-stdio/${DIGEST}/server`,
    ),
  );
  assertThrows(
    () =>
      readWorkerLaunchPermissions(
        { ...env, BAKERY_WORKER_MCP_STDIO_PROGRAMS: "files" },
        "/workspace",
      ),
    Error,
    "BAKERY_WORKER_MCP_STDIO_PROGRAMS",
  );
});
