import { assertStringIncludes } from "@std/assert";
import { dirname, join } from "node:path";
import { denoCacheDirectory } from "../helpers/deno-cache-directory.ts";

const cgroupRoot = Deno.env.get("BAKERY_TEST_CGROUP_ROOT")?.trim();
const WORKER_ROOT = new URL("../../apps/worker/", import.meta.url).pathname;
const STARTED = "WORKER_SUPERVISOR_STARTUP_REACHED";

Deno.test({
  name: "a worker launched by run-worker.sh reaches its supervisor",
  ignore: !cgroupRoot,
  fn: async () => {
    const base = await Deno.makeTempDir({ prefix: "bakery-worker-start-" });
    try {
      const token = join(base, "enrollment-token");
      await Deno.writeTextFile(token, "unused-token\n", { mode: 0o600 });
      const worker = new Deno.Command("/usr/bin/bash", {
        args: ["scripts/run-worker.sh"],
        cwd: WORKER_ROOT,
        clearEnv: true,
        env: {
          PATH: `${dirname(Deno.execPath())}:/usr/bin:/bin`,
          HOME: base,
          DENO_DIR: await denoCacheDirectory(),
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
      } finally {
        clearTimeout(deadline);
        await errors;
      }
    } finally {
      await Deno.remove(base, { recursive: true });
    }
  },
});
