import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import {
  HOST_PROFILE_SKIP_REASON,
  LAUNCH_TESTS_SKIPPED,
  launcherReportsMissingProfile,
  reportSkip,
} from "../../scripts/ci/native-worker-host-profile.ts";

const cgroupRoot = Deno.env.get("BAKERY_TEST_CGROUP_ROOT")?.trim();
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

Deno.test({
  name:
    "on a host that lets the launcher run, the probe does not report a missing profile",
  ignore: restrictsNamespaces,
  fn: () => {
    assertEquals(launcherReportsMissingProfile(), false);
  },
});

Deno.test({
  name: "a worker launched by run-worker.sh reaches its supervisor",
  ignore: !cgroupRoot || profileMissing,
  fn: async () => {
    const base = await Deno.makeTempDir({ prefix: "bakery-worker-start-" });
    try {
      const token = join(base, "enrollment-token");
      await Deno.writeTextFile(token, "unused-token\n", { mode: 0o600 });
      const stale = join(base, "state", "mcp-stdio", "0".repeat(64), "server");
      await Deno.mkdir(dirname(stale), { recursive: true, mode: 0o700 });
      await Deno.writeTextFile(stale, "left by an earlier launch\n", {
        mode: 0o500,
      });
      const worker = new Deno.Command("/usr/bin/bash", {
        args: ["scripts/run-worker.sh"],
        cwd: WORKER_ROOT,
        clearEnv: true,
        env: {
          PATH: `${dirname(Deno.execPath())}:/usr/bin:/bin`,
          HOME: base,
          BAKERY_ENV: "test",
          BAKERY_SERVER_URL: "http://127.0.0.1:9",
          BAKERY_WORKER_CGROUP_ROOT: cgroupRoot!,
          BAKERY_WORKER_ENROLLMENT_TOKEN_FILE: token,
          BAKERY_WORKER_STATE_DIR: join(base, "state"),
          BAKERY_WORKER_CAPABILITIES: "git",
          BAKERY_WORKER_STARTUP_MARKER: "1",
        },
        stdout: "piped",
        stderr: "piped",
      }).spawn();
      const errors = new Response(worker.stderr).text();
      const deadline = setTimeout(() => worker.kill("SIGTERM"), 120_000);
      let printed = "";
      let stopping = false;
      try {
        const decoder = new TextDecoder();
        for await (const chunk of worker.stdout) {
          printed += decoder.decode(chunk, { stream: true });
          if (!stopping && printed.includes(STARTED)) {
            stopping = true;
            worker.kill("SIGTERM");
          }
        }
        await worker.status;
        assertStringIncludes(printed, STARTED, await errors);
        await assertRejects(() => Deno.stat(stale), Deno.errors.NotFound);
      } finally {
        clearTimeout(deadline);
        await errors;
      }
    } finally {
      await Deno.remove(base, { recursive: true });
    }
  },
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

Deno.test({
  name: "stdio MCP programs answer a tool call under run-worker.sh grants",
  ignore: !cgroupRoot || profileMissing,
  fn: async () => {
    const base = await Deno.makeTempDir({ prefix: "bakery-worker-stdio-" });
    try {
      const body = await Deno.readTextFile(STDIO_PROGRAM);
      const specs = await Promise.all(
        [["allowed", body], ["sandboxed", `${body}\n`]].map(
          async ([name, source]) => {
            const command = join(base, "programs", name!);
            await Deno.mkdir(dirname(command), { recursive: true });
            await Deno.writeTextFile(command, source!, { mode: 0o700 });
            const artifactDigest = createHash("sha256").update(source!)
              .digest("hex");
            return { command, args: [], artifactDigest };
          },
        ),
      );
      const shim = join(base, "state", "test-shim");
      await Deno.mkdir(shim, { recursive: true });
      const repositoryRoot = new URL("../../", import.meta.url).pathname;
      const child = join(shim, "child.ts");
      await Deno.writeTextFile(
        child,
        (await Deno.readTextFile(STDIO_CHILD)).replaceAll(
          '"../../',
          `"${repositoryRoot}`,
        ),
      );
      await Deno.writeTextFile(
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
exec ${quoted(Deno.execPath())} "\${args[@]}"
`,
        { mode: 0o700 },
      );
      const launched = await new Deno.Command("/usr/bin/bash", {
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
        signal: AbortSignal.timeout(120_000),
      }).output();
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
      await Deno.remove(base, { recursive: true });
    }
  },
});
