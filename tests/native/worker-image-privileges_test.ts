import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";

const REPOSITORY = new URL("../../", import.meta.url).pathname;
const COMPOSE = await Deno.readTextFile(`${REPOSITORY}infra/compose.yaml`);
const DROP_LINE =
  "exec setpriv --reuid=1000 --regid=1000 --clear-groups bash scripts/run-worker.sh";
const WORKER_SERVICE = COMPOSE.slice(
  COMPOSE.indexOf("\n  worker:\n"),
  COMPOSE.indexOf("\n  worker-pair:") > 0
    ? COMPOSE.indexOf("\n  worker-pair:")
    : undefined,
);

test("the worker service drops to uid 1000 and adds only the three setup capabilities", () => {
  assertStringIncludes(WORKER_SERVICE, DROP_LINE);
  assertStringIncludes(WORKER_SERVICE, 'cap_drop: ["ALL"]');
  assertStringIncludes(
    WORKER_SERVICE,
    'cap_add: ["CHOWN", "SETUID", "SETGID"]',
  );
  assertStringIncludes(WORKER_SERVICE, "- no-new-privileges:true");
});

test(
  "the process that starts the worker is uid 1000 with no effective capabilities",
  { skip: Deno.env.get("BAKERY_TEST_DOCKER") !== "1" },
  async () => {
    const tag = "bakery-worker-privileges-test:local";
    const build = await new Deno.Command("docker", {
      args: ["build", "-q", "-f", "apps/worker/Dockerfile", "-t", tag, "."],
      cwd: REPOSITORY,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(build.code, 0, new TextDecoder().decode(build.stderr));
    try {
      const probe =
        "exec setpriv --reuid=1000 --regid=1000 --clear-groups sh -c 'id -u; grep ^CapEff /proc/self/status; grep ^CapBnd /proc/self/status'";
      const run = await new Deno.Command("docker", {
        args: [
          "run",
          "--rm",
          "--cap-drop",
          "ALL",
          "--cap-add",
          "CHOWN",
          "--cap-add",
          "SETUID",
          "--cap-add",
          "SETGID",
          "--security-opt",
          "no-new-privileges:true",
          tag,
          "sh",
          "-c",
          probe,
        ],
        stdout: "piped",
        stderr: "piped",
      }).output();
      const text = new TextDecoder().decode(run.stdout);
      assertEquals(run.code, 0, new TextDecoder().decode(run.stderr));
      const lines = text.trim().split("\n");
      assertEquals(lines[0], "1000");
      assertEquals(lines[1].split(/\s+/)[1], "0000000000000000");
      assert(lines[2].split(/\s+/)[1] !== undefined);
    } finally {
      await new Deno.Command("docker", { args: ["rmi", "-f", tag] }).output();
    }
  },
);
