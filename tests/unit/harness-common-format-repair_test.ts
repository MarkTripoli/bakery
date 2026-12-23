import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  buildRepairPrompt,
  formatFixArgv,
  formatRepairWorktree,
  formatterEnvironment,
  type HarnessPatchPublicationOptions,
  publishFormatterOnlyRepair,
  type RepairFailedCheck,
  type RepairFormatterCache,
  type RepairRequest,
} from "../../apps/worker/src/harness-common.ts";
import { prepareCheckCache } from "../../apps/worker/src/check-network.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  access,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

function failedCheck(
  checkId: string,
  argv: readonly string[] | null,
): RepairFailedCheck {
  return {
    checkRunId: `${checkId}-run`,
    checkId,
    result: "failed",
    reason: "exit 1",
    exitCode: 1,
    argv,
  };
}

function request(failedChecks: RepairFailedCheck[]): RepairRequest {
  return { revision: "a".repeat(40), findings: [], failedChecks };
}

async function present(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function publication(
  repository: string,
  baseSha: string,
  published: Uint8Array[] = [],
): HarnessPatchPublicationOptions {
  return {
    assignment: { ...localAssignment(), agentSessionId: "session-1" },
    repository,
    baseSha,
    signal: new AbortController().signal,
    publish: async (artifact) => {
      published.push(artifact.bytes);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(artifact.bytes),
      );
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: Array.from(
          new Uint8Array(digest),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join(""),
      };
    },
    commitMessage: "format repair",
    commitUserEmail: "writer@bakery.local",
    commitUserName: "Writer",
    artifactName: "format.patch",
    source: "test",
    commitFailureCode: "TEST_COMMIT_FAILED",
    digestMismatchCode: "TEST_DIGEST_MISMATCH",
    gitFailurePrefix: "TEST_HARNESS",
  };
}

const FORMAT = failedCheck("format", ["deno", "fmt", "--check"]);
const LINT = failedCheck("lint", ["deno", "lint"]);

test("the fix command is the check command without its check flag", () => {
  assertEquals(formatFixArgv(FORMAT), ["deno", "fmt"]);
  assertEquals(formatFixArgv(LINT), undefined);
  assertEquals(formatFixArgv(failedCheck("format", null)), undefined);
  assertEquals(
    formatFixArgv(failedCheck("format", ["deno", "fmt"])),
    undefined,
  );
});

test("the fix command covers dprint, prettier and package scripts", () => {
  assertEquals(formatFixArgv(failedCheck("format", ["dprint", "check"])), [
    "dprint",
    "fmt",
  ]);
  assertEquals(
    formatFixArgv(failedCheck("fmt", ["npx", "prettier", "--check", "."])),
    ["npx", "prettier", "--write", "."],
  );
  assertEquals(formatFixArgv(failedCheck("format", ["pnpm", "fmt:check"])), [
    "pnpm",
    "fmt",
  ]);
  assertEquals(
    formatFixArgv(failedCheck("format", ["npm", "run", "format-check"])),
    ["npm", "run", "format"],
  );
  assertEquals(
    formatFixArgv(failedCheck("format", ["make", "fmt:check"])),
    undefined,
  );
});

test("a format-only failure is fixed by the formatter before the agent", async () => {
  const repository = await prepareScratchRepository("format-only-");
  const ran: string[][] = [];
  const result = await formatRepairWorktree(
    request([FORMAT]),
    repository.dir,
    new AbortController().signal,
    async (argv, cwd) => {
      ran.push([...argv]);
      await writeFile(join(cwd, "notes.txt"), "formatted\n");
      return 0;
    },
  );
  assertEquals(ran, [["deno", "fmt"]]);
  assert(result.formatted);
  assertEquals(result.request.failedChecks, []);
  assert(buildRepairPrompt(result.request).includes("already ran"));
});

test("a failure with lint keeps the lint failure for the agent", async () => {
  const repository = await prepareScratchRepository("format-and-lint-");
  const result = await formatRepairWorktree(
    request([FORMAT, LINT]),
    repository.dir,
    new AbortController().signal,
    async (_argv, cwd) => {
      await writeFile(join(cwd, "notes.txt"), "formatted\n");
      return 0;
    },
  );
  assert(result.formatted);
  assertEquals(result.request.failedChecks.map(({ checkId }) => checkId), [
    "lint",
  ]);
  assert(buildRepairPrompt(result.request).includes('"checkId": "lint"'));
});

test("a formatter that fails leaves the request for the agent unchanged", async () => {
  const repository = await prepareScratchRepository("format-fails-");
  const original = request([FORMAT]);
  const result = await formatRepairWorktree(
    original,
    repository.dir,
    new AbortController().signal,
    async (_argv, cwd) => {
      await writeFile(join(cwd, "half-formatted.txt"), "half\n");
      return 1;
    },
  );
  assertFalse(result.formatted);
  assertEquals(result.request, original);
  assertFalse(await present(join(repository.dir, "half-formatted.txt")));
});

test("a formatter that throws rolls back its partial change", async () => {
  const repository = await prepareScratchRepository("format-throws-");
  const original = request([FORMAT]);
  const result = await formatRepairWorktree(
    original,
    repository.dir,
    new AbortController().signal,
    async (_argv, cwd) => {
      await writeFile(join(cwd, "half-formatted.txt"), "half\n");
      throw new Error("formatter crashed");
    },
  );
  assertFalse(result.formatted);
  assertEquals(result.request, original);
  assertFalse(await present(join(repository.dir, "half-formatted.txt")));
});

test("a format-only request whose formatter fails ends with a named fault", async () => {
  const repository = await prepareScratchRepository("format-only-fault-");
  const formatting = await formatRepairWorktree(
    request([FORMAT]),
    repository.dir,
    new AbortController().signal,
    () => Promise.resolve(1),
  );
  assertFalse(formatting.formatted);
  assert(formatting.failure?.includes("deno fmt"));
  const outcome = await publishFormatterOnlyRepair(
    formatting,
    publication(repository.dir, repository.baseSha),
  );
  assert(outcome?.status === "failed");
  assertEquals(outcome.fault.code, "TEST_HARNESS_FORMAT_FAILED");
});

test("a mixed failure whose formatter fails still goes to the agent", async () => {
  const repository = await prepareScratchRepository("format-mixed-fault-");
  const formatting = await formatRepairWorktree(
    request([FORMAT, LINT]),
    repository.dir,
    new AbortController().signal,
    () => Promise.resolve(1),
  );
  assertEquals(
    await publishFormatterOnlyRepair(
      formatting,
      publication(repository.dir, repository.baseSha),
    ),
    undefined,
  );
});

test("a formatter that changes nothing leaves the request for the agent unchanged", async () => {
  const repository = await prepareScratchRepository("format-noop-");
  const original = request([FORMAT]);
  const result = await formatRepairWorktree(
    original,
    repository.dir,
    new AbortController().signal,
    () => Promise.resolve(0),
  );
  assertFalse(result.formatted);
  assertEquals(result.request, original);
});
test("a format-only repair publishes the formatted files and completes without the agent", async () => {
  const repository = await prepareScratchRepository("format-publish-");
  const formatting = await formatRepairWorktree(
    request([FORMAT]),
    repository.dir,
    new AbortController().signal,
    async (_argv, cwd) => {
      await writeFile(join(cwd, "notes.txt"), "formatted\n");
      return 0;
    },
  );
  const published: Uint8Array[] = [];
  const outcome = await publishFormatterOnlyRepair(
    formatting,
    publication(repository.dir, repository.baseSha, published),
  );
  assert(outcome?.status === "completed");
  assert(outcome.result.headSha !== repository.baseSha);
  assert(
    published.some((bytes) =>
      new TextDecoder().decode(bytes).includes("+formatted")
    ),
  );
});

test("a format-only request whose formatter changes nothing ends with a named fault", async () => {
  const repository = await prepareScratchRepository("format-noop-fault-");
  const formatting = await formatRepairWorktree(
    request([FORMAT]),
    repository.dir,
    new AbortController().signal,
    () => Promise.resolve(0),
  );
  const outcome = await publishFormatterOnlyRepair(
    formatting,
    publication(repository.dir, repository.baseSha),
  );
  assert(outcome?.status === "failed");
  assertEquals(outcome.fault.code, "TEST_HARNESS_FORMAT_FAILED");
});

async function formatterScript(body: string): Promise<string> {
  const directory = await makeTempDir({ prefix: "format-script-" });
  const path = join(directory, "formatter.sh");
  await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

async function cacheFor(scope: RepairFormatterCache) {
  return await prepareCheckCache(scope.stateDir, {
    repositoryId: scope.repositoryId,
    revision: scope.revision,
    baseSha: scope.baseSha,
  });
}

async function cacheScope(
  secrets: string[] = [],
): Promise<RepairFormatterCache> {
  return {
    stateDir: await makeTempDir({ prefix: "format-state-" }),
    repositoryId: crypto.randomUUID(),
    revision: "a".repeat(40),
    baseSha: "b".repeat(40),
    secrets,
  };
}

test("the repair formatter runs with the cache and store the check used", async () => {
  const repository = await prepareScratchRepository("format-cache-");
  const scope = await cacheScope();
  const expected = (await cacheFor(scope)).environment;
  const script = await formatterScript(
    'printf "%s|%s" "$pnpm_config_store_dir" "$COREPACK_HOME" > "$PWD/seen.txt"',
  );
  const result = await formatRepairWorktree(
    request([failedCheck("format", [script, "--check"])]),
    repository.dir,
    new AbortController().signal,
    undefined,
    scope,
  );
  assert(result.formatted);
  assertEquals(
    await readFile(join(repository.dir, "seen.txt"), "utf8"),
    `${expected.pnpm_config_store_dir}|${expected.COREPACK_HOME}`,
  );
});

test("the repair formatter runs offline and pnpm does not install first", async () => {
  const repository = await prepareScratchRepository("format-offline-");
  const scope = await cacheScope();
  const script = await formatterScript(
    'printf "%s|%s|%s" "$COREPACK_ENABLE_NETWORK" "$COREPACK_ENABLE_DOWNLOAD_PROMPT" "$pnpm_config_verify_deps_before_run" > "$PWD/seen.txt"',
  );
  const result = await formatRepairWorktree(
    request([failedCheck("format", [script, "--check"])]),
    repository.dir,
    new AbortController().signal,
    undefined,
    scope,
  );
  assert(result.formatted);
  assertEquals(
    await readFile(join(repository.dir, "seen.txt"), "utf8"),
    "0|0|false",
  );
});

test("the offline install runs before the formatter and its failure shows its output", async () => {
  const repository = await prepareScratchRepository("format-install-");
  await writeFile(
    join(repository.dir, "pnpm-lock.yaml"),
    "lockfileVersion: 9\n",
  );
  const bin = await makeTempDir({ prefix: "format-fake-pnpm-" });
  await writeFile(
    join(bin, "pnpm"),
    '#!/bin/sh\necho "offline install refused" >&2\nexit 1\n',
    { mode: 0o755 },
  );
  const inherited = process.env.PATH;
  process.env.PATH = `${bin}:${inherited ?? ""}`;
  try {
    const formatting = await formatRepairWorktree(
      request([failedCheck("format", ["dprint", "check"])]),
      repository.dir,
      new AbortController().signal,
      undefined,
      await cacheScope(),
    );
    assertFalse(formatting.formatted);
    assert(formatting.failure?.includes("--offline --frozen-lockfile"));
    assert(formatting.failure?.includes("offline install refused"));
  } finally {
    if (inherited === undefined) delete process.env.PATH;
    else process.env.PATH = inherited;
  }
});

test("the offline install succeeds, the formatter runs with the check cache and node_modules is removed", async () => {
  const repository = await prepareScratchRepository("format-install-ok-");
  await writeFile(
    join(repository.dir, "pnpm-lock.yaml"),
    "lockfileVersion: 9\n",
  );
  const bin = await makeTempDir({ prefix: "format-fake-pnpm-ok-" });
  const log = join(bin, "calls.log");
  await writeFile(
    join(bin, "pnpm"),
    `#!/bin/sh\nprintf 'pnpm %s|%s|%s|%s\\n' "$*" "$COREPACK_HOME" "$pnpm_config_store_dir" "$COREPACK_ENABLE_NETWORK" >> "${log}"\nmkdir -p "$PWD/node_modules/.bin" && touch "$PWD/node_modules/.modules.yaml"\nexit 0\n`,
    { mode: 0o755 },
  );
  await writeFile(
    join(bin, "dprint"),
    `#!/bin/sh\nprintf 'dprint %s|%s|%s|%s|%s\\n' "$*" "$COREPACK_HOME" "$pnpm_config_store_dir" "$COREPACK_ENABLE_NETWORK" "$(ls -d "$PWD/node_modules" 2>/dev/null)" >> "${log}"\necho formatted > "$PWD/formatted.txt"\nexit 0\n`,
    { mode: 0o755 },
  );
  const scope = await cacheScope();
  const expected = (await cacheFor(scope)).environment;
  const inherited = process.env.PATH;
  process.env.PATH = `${bin}:${inherited ?? ""}`;
  try {
    const formatting = await formatRepairWorktree(
      request([failedCheck("format", ["dprint", "check"])]),
      repository.dir,
      new AbortController().signal,
      undefined,
      scope,
    );
    assert(formatting.formatted);
    assertEquals(formatting.request.failedChecks, []);
  } finally {
    if (inherited === undefined) delete process.env.PATH;
    else process.env.PATH = inherited;
  }
  const calls = (await readFile(log, "utf8")).trim().split("\n");
  const shared =
    `${expected.COREPACK_HOME}|${expected.pnpm_config_store_dir}|0`;
  assertEquals(calls.length, 2);
  assertEquals(
    calls[0],
    `pnpm install --offline --frozen-lockfile|${shared}`,
  );
  assertEquals(
    calls[1],
    `dprint fmt|${shared}|${join(repository.dir, "node_modules")}`,
  );
  assertFalse(await present(join(repository.dir, "node_modules")));
});

const NO_NETWORK =
  'echo "getaddrinfo ENOTFOUND registry.npmjs.org" >&2; exit 1';

const OFFLINE_AWARE_PNPM = [
  "#!/bin/sh",
  'if [ "$COREPACK_ENABLE_NETWORK" != "0" ] && [ ! -f "$COREPACK_HOME/pnpm-ready" ]; then ' +
  NO_NETWORK + "; fi",
  'if [ "$1" = "install" ]; then',
  '  case " $* " in *" --offline "*) ;; *) ' + NO_NETWORK + " ;; esac",
  '  [ -f "$pnpm_config_store_dir/seeded" ] || { echo "ERR_PNPM_NO_OFFLINE_TARBALL" >&2; exit 1; }',
  '  mkdir -p "$PWD/node_modules/.bin" && touch "$PWD/node_modules/.modules.yaml"',
  "  exit 0",
  "fi",
  'if [ "$pnpm_config_verify_deps_before_run" != "false" ]; then ' +
  NO_NETWORK + "; fi",
  '[ -f "$PWD/node_modules/.modules.yaml" ] || { echo "dprint: not found" >&2; exit 1; }',
  'echo "formatted $*" > "$PWD/formatted.txt"',
  "exit 0",
  "",
].join("\n");

test("the format repair passes with no network, from the check's corepack home and store", async () => {
  const repository = await prepareScratchRepository("format-no-network-");
  await writeFile(
    join(repository.dir, "pnpm-lock.yaml"),
    "lockfileVersion: 9\n",
  );
  const scope = await cacheScope();
  const cache = (await cacheFor(scope)).environment;
  await writeFile(join(cache.COREPACK_HOME!, "pnpm-ready"), "");
  await writeFile(join(cache.pnpm_config_store_dir!, "seeded"), "");
  const bin = await makeTempDir({ prefix: "format-no-network-bin-" });
  await writeFile(join(bin, "pnpm"), OFFLINE_AWARE_PNPM, { mode: 0o755 });
  const inherited = process.env.PATH;
  process.env.PATH = `${bin}:${inherited ?? ""}`;
  try {
    const formatting = await formatRepairWorktree(
      request([failedCheck("format", ["pnpm", "fmt:check"])]),
      repository.dir,
      new AbortController().signal,
      undefined,
      scope,
    );
    assertEquals(formatting.failure, undefined);
    assert(formatting.formatted);
  } finally {
    if (inherited === undefined) delete process.env.PATH;
    else process.env.PATH = inherited;
  }
  assertEquals(
    await readFile(join(repository.dir, "formatted.txt"), "utf8"),
    "formatted fmt\n",
  );
  assertFalse(await present(join(repository.dir, "node_modules")));
});

async function noNetworkRepair(
  prefix: string,
  prepare: (dir: string) => Promise<void>,
): Promise<{ dir: string; installs: number }> {
  const repository = await prepareScratchRepository(prefix);
  await writeFile(
    join(repository.dir, "pnpm-lock.yaml"),
    "lockfileVersion: 9\n",
  );
  await prepare(repository.dir);
  const scope = await cacheScope();
  const cache = (await cacheFor(scope)).environment;
  await writeFile(join(cache.COREPACK_HOME!, "pnpm-ready"), "");
  await writeFile(join(cache.pnpm_config_store_dir!, "seeded"), "");
  const bin = await makeTempDir({ prefix: `${prefix}bin-` });
  const log = join(bin, "installs.log");
  await writeFile(
    join(bin, "pnpm"),
    OFFLINE_AWARE_PNPM.replace(
      'if [ "$1" = "install" ]; then',
      `if [ "$1" = "install" ]; then echo install >> "${log}"`,
    ),
    { mode: 0o755 },
  );
  const inherited = process.env.PATH;
  process.env.PATH = `${bin}:${inherited ?? ""}`;
  try {
    const formatting = await formatRepairWorktree(
      request([failedCheck("format", ["pnpm", "fmt:check"])]),
      repository.dir,
      new AbortController().signal,
      undefined,
      scope,
    );
    assertEquals(formatting.failure, undefined);
    assert(formatting.formatted);
  } finally {
    if (inherited === undefined) delete process.env.PATH;
    else process.env.PATH = inherited;
  }
  const installs = await present(log)
    ? (await readFile(log, "utf8")).trim().split("\n").length
    : 0;
  return { dir: repository.dir, installs };
}

test("a node_modules folder with no finished install still gets the offline install", async () => {
  const { installs } = await noNetworkRepair(
    "format-stale-modules-",
    async (dir) => {
      await mkdir(join(dir, "node_modules", ".cache"), { recursive: true });
      await writeFile(
        join(dir, "node_modules", ".pnpm-workspace-state-v1.json"),
        "{}",
      );
    },
  );
  assertEquals(installs, 1);
});

test("a fetched node_modules with a modules file but no bins still gets the offline install", async () => {
  const { installs } = await noNetworkRepair(
    "format-fetched-modules-",
    async (dir) => {
      await mkdir(join(dir, "node_modules", ".pnpm"), { recursive: true });
      await writeFile(join(dir, "node_modules", ".modules.yaml"), "");
    },
  );
  assertEquals(installs, 1);
});

test("a finished install is reused and kept", async () => {
  const { dir, installs } = await noNetworkRepair(
    "format-installed-modules-",
    async (dir) => {
      await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
      await writeFile(join(dir, "node_modules", ".modules.yaml"), "");
    },
  );
  assertEquals(installs, 0);
  assert(await present(join(dir, "node_modules", ".modules.yaml")));
});

test("a formatter that exits non-zero keeps its output in the step error", async () => {
  const repository = await prepareScratchRepository("format-output-");
  const secret = "s3cr3t-token-value";
  const scope = await cacheScope([secret]);
  const script = await formatterScript(
    `echo "stdout line ${secret}"\necho "stderr line" >&2\nexit 1`,
  );
  const formatting = await formatRepairWorktree(
    request([failedCheck("format", [script, "--check"])]),
    repository.dir,
    new AbortController().signal,
    undefined,
    scope,
  );
  assertFalse(formatting.formatted);
  assert(formatting.failure?.includes("exited with status 1"));
  assert(formatting.failure?.includes("stdout line [redacted]"));
  assert(formatting.failure?.includes("stderr line"));
  assertFalse(formatting.failure?.includes(secret) ?? true);
  const outcome = await publishFormatterOnlyRepair(
    formatting,
    publication(repository.dir, repository.baseSha),
  );
  assert(outcome?.status === "failed");
  assertEquals(outcome.fault.code, "TEST_HARNESS_FORMAT_FAILED");
  assert(outcome.fault.detail.includes("stderr line"));
});

test("a formatter run reports output returned by an injected runner", async () => {
  const repository = await prepareScratchRepository("format-injected-");
  const formatting = await formatRepairWorktree(
    request([FORMAT]),
    repository.dir,
    new AbortController().signal,
    () => Promise.resolve({ code: 2, stderr: "bad quote" }),
  );
  assert(formatting.failure?.includes("status 2"));
  assert(formatting.failure?.includes("bad quote"));
});

async function withPath<T>(
  path: string,
  action: () => Promise<T>,
): Promise<T> {
  const inherited = process.env.PATH;
  process.env.PATH = path;
  try {
    return await action();
  } finally {
    if (inherited === undefined) delete process.env.PATH;
    else process.env.PATH = inherited;
  }
}

test("the formatter resolves an already-installed pnpm without a download", async () => {
  const home = await makeTempDir({ prefix: "format-env-" });
  const installedBin = await makeTempDir({ prefix: "format-installed-" });
  const installed = join(installedBin, "pnpm");
  await writeFile(installed, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    const environment = await withPath(
      installedBin,
      () => formatterEnvironment(home),
    );
    assertEquals(environment.HOME, home);
    assertEquals(environment.COREPACK_ENABLE_NETWORK, "0");
    const bin = join(home, "bin");
    assert(environment.PATH?.split(":").includes(bin));
    assertEquals(await readlink(join(bin, "pnpm")), await realpath(installed));
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(installedBin, { recursive: true, force: true });
  }
});

test("a missing pnpm fails the format repair with a plain setup error naming pnpm", async () => {
  const repository = await prepareScratchRepository("format-no-pnpm-");
  const emptyBin = await makeTempDir({ prefix: "format-no-pnpm-bin-" });
  const nodeBin = dirname(process.execPath);
  const hasPnpmBesideNode = await present(join(nodeBin, "pnpm"));
  if (hasPnpmBesideNode) return;
  const scope = await cacheScope();
  const formatting = await withPath(
    emptyBin,
    () =>
      formatRepairWorktree(
        request([failedCheck("format", ["pnpm", "fmt:check"])]),
        repository.dir,
        new AbortController().signal,
        undefined,
        scope,
      ),
  );
  assertFalse(formatting.formatted);
  assertEquals(
    formatting.failure,
    "pnpm is not installed on this worker, so the formatter cannot run.",
  );
  const outcome = await publishFormatterOnlyRepair(
    formatting,
    publication(repository.dir, repository.baseSha),
  );
  assert(outcome?.status === "failed");
  assertEquals(outcome.fault.code, "TEST_HARNESS_FORMAT_FAILED");
  assert(outcome.fault.detail.includes("pnpm"));
});
