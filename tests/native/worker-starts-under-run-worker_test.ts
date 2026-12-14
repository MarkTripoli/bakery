import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import process from "node:process";
import { isNotFound } from "../helpers/fs-errors.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { spawnChild, streamText } from "../../scripts/ci/run-command.ts";
import { commandOutput } from "../helpers/command-output.ts";
import {
  HOST_PROFILE_SKIP_REASON,
  LAUNCH_TESTS_SKIPPED,
  launcherReportsMissingProfile,
  reportSkip,
} from "../../scripts/ci/native-worker-host-profile.ts";

const cgroupRoot = process.env.BAKERY_TEST_CGROUP_ROOT?.trim();
const WORKER_ROOT = new URL("../../apps/worker/", import.meta.url).pathname;
const STARTED = "WORKER_SUPERVISOR_STARTUP_REACHED";
const profileMissing = Boolean(cgroupRoot) && launcherReportsMissingProfile();
if (profileMissing) {
  reportSkip(HOST_PROFILE_SKIP_REASON, { check: LAUNCH_TESTS_SKIPPED });
}

const restrictsNamespaces = (() => {
  try {
    return readFileSync(
      "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
      "utf8",
    ).trim() === "1";
  } catch {
    return false;
  }
})();

test(
  "on a host that lets the launcher run, the probe does not report a missing profile",
  { skip: restrictsNamespaces },
  () => {
    assertEquals(launcherReportsMissingProfile(), false);
  },
);

test("a worker launched by run-worker.sh reaches its supervisor", {
  skip: !cgroupRoot || profileMissing,
}, async () => {
  const base = await makeTempDir({ prefix: "bakery-worker-start-" });
  try {
    const token = join(base, "enrollment-token");
    await writeFile(token, "unused-token\n", { mode: 0o600 });
    const stale = join(base, "state", "mcp-stdio", "0".repeat(64), "server");
    await mkdir(dirname(stale), { recursive: true, mode: 0o700 });
    await writeFile(stale, "left by an earlier launch\n", {
      mode: 0o500,
    });
    const worker = spawnChild("/usr/bin/bash", ["scripts/run-worker.sh"], {
      cwd: WORKER_ROOT,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: base,
        BAKERY_ENV: "test",
        BAKERY_SERVER_URL: "http://127.0.0.1:9",
        BAKERY_WORKER_CGROUP_ROOT: cgroupRoot!,
        BAKERY_WORKER_ENROLLMENT_TOKEN_FILE: token,
        BAKERY_WORKER_STATE_DIR: join(base, "state"),
        BAKERY_WORKER_CAPABILITIES: "git",
        BAKERY_WORKER_STARTUP_MARKER: "1",
      },
    });
    const errors = streamText(worker.stderr);
    const deadline = setTimeout(() => worker.kill("SIGTERM"), 120_000);
    let printed = "";
    let stopping = false;
    try {
      const decoder = new TextDecoder();
      for await (const chunk of worker.stdout ?? []) {
        printed += decoder.decode(chunk, { stream: true });
        if (!stopping && printed.includes(STARTED)) {
          stopping = true;
          worker.kill("SIGTERM");
        }
      }
      await worker.status;
      assertStringIncludes(printed, STARTED, await errors);
      assert(isNotFound(await stat(stale).then(() => null, (error) => error)));
    } finally {
      clearTimeout(deadline);
      await errors;
    }
  } finally {
    await rm(base, { recursive: true });
  }
});

const STDIO_CHILD = new URL(
  "../helpers/worker-launch-stdio.child.ts",
  import.meta.url,
).pathname;
const STDIO_PROGRAM = new URL(
  "../fixtures/stdio-mcp/answers-one-call.sh",
  import.meta.url,
).pathname;

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

test("stdio MCP programs answer a tool call under run-worker.sh grants", {
  skip: !cgroupRoot || profileMissing,
}, async () => {
  const base = await makeTempDir({ prefix: "bakery-worker-stdio-" });
  try {
    const body = await readFile(STDIO_PROGRAM, "utf8");
    const specs = await Promise.all(
      [["allowed", body], ["sandboxed", `${body}\n`]].map(
        async ([name, source]) => {
          const command = join(base, "programs", name!);
          await mkdir(dirname(command), { recursive: true });
          await writeFile(command, source!, { mode: 0o700 });
          const artifactDigest = createHash("sha256").update(source!)
            .digest("hex");
          return { command, args: [], artifactDigest };
        },
      ),
    );
    const shim = join(base, "state", "test-shim");
    await mkdir(shim, { recursive: true });
    const repositoryRoot = new URL("../../", import.meta.url).pathname;
    const child = join(shim, "child.ts");
    await writeFile(
      child,
      (await readFile(STDIO_CHILD, "utf8")).replaceAll(
        '"../../',
        `"${repositoryRoot}`,
      ),
    );
    await writeFile(
      join(shim, "node"),
      `#!/usr/bin/bash
args=("$@")
if [[ "\${args[0]:-}" == -p ]]; then
  printf '%s\n' "$0"
  exit 0
fi
last=$((\${#args[@]} - 1))
if [[ "\${args[$last]}" == src/main.ts ]]; then
  args=("\${args[@]:0:last}" ${quoted(child)} ${quoted(JSON.stringify(specs))})
fi
exec ${quoted(process.execPath)} "\${args[@]}"
`,
      { mode: 0o700 },
    );
    const launched = await commandOutput("/usr/bin/bash", {
      args: ["scripts/run-worker.sh"],
      cwd: WORKER_ROOT,
      clearEnv: true,
      env: {
        PATH: `${shim}:/usr/bin:/bin`,
        HOME: base,
        BAKERY_ENV: "test",
        BAKERY_SERVER_URL: "http://127.0.0.1:9",
        BAKERY_WORKER_CGROUP_ROOT: cgroupRoot!,
        BAKERY_WORKER_STATE_DIR: join(base, "state"),
        BAKERY_WORKER_CAPABILITIES: "git",
        BAKERY_WORKER_MCP_STDIO_ALLOWLIST: `${specs[0]!.artifactDigest},${
          "0".repeat(64)
        }`,
        BAKERY_WORKER_MCP_STDIO_PROGRAMS: specs.map((spec) => spec.command)
          .join(","),
      },
      timeoutMs: 120_000,
    });
    const printed = new TextDecoder().decode(launched.stdout);
    const report = printed.split("\n")
      .find((line) => line.startsWith("STDIO_LAUNCH "));
    assert(report, new TextDecoder().decode(launched.stderr));
    const { calls, wider } = JSON.parse(report.slice("STDIO_LAUNCH ".length));
    const content = [{ type: "text", text: "answered" }];
    assertEquals(calls, [
      { isolation: "allowlisted", content },
      { isolation: "sandbox", content },
    ]);
    assertEquals(
      Object.entries(wider).filter(([, state]) => state === "granted"),
      [],
    );
  } finally {
    await rm(base, { recursive: true });
  }
});
