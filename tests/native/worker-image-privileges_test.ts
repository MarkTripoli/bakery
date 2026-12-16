import { test } from "node:test";
import { readFile } from "node:fs/promises";
import process from "node:process";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";

const REPOSITORY = new URL("../../", import.meta.url).pathname;
const COMPOSE = await readFile(`${REPOSITORY}infra/compose.yaml`, "utf8");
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
  assertStringIncludes(WORKER_SERVICE, 'user: "0:0"');
});

test("the worker image defaults to uid 1000 so only the compose setup step runs as root", async () => {
  const image = await readFile(`${REPOSITORY}apps/worker/Dockerfile`, "utf8");
  const users = [...image.matchAll(/^USER (.+)$/gm)].map((match) => match[1]);
  assertEquals(users.at(-1), "1000:1000");
});

test(
  "the process that starts the worker is uid 1000 with no effective capabilities",
  { skip: process.env.BAKERY_TEST_DOCKER !== "1" },
  async () => {
    const tag = "bakery-worker-privileges-test:local";
    const build = await commandOutput("docker", {
      args: ["build", "-q", "-f", "apps/worker/Dockerfile", "-t", tag, "."],
      cwd: REPOSITORY,
    });
    assertEquals(build.code, 0, new TextDecoder().decode(build.stderr));
    try {
      const probe =
        "exec setpriv --reuid=1000 --regid=1000 --clear-groups sh -c 'id -u; grep ^CapEff /proc/self/status; grep ^CapBnd /proc/self/status'";
      const run = await commandOutput("docker", {
        args: [
          "run",
          "--rm",
          "--user",
          "0:0",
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
      });
      const text = new TextDecoder().decode(run.stdout);
      assertEquals(run.code, 0, new TextDecoder().decode(run.stderr));
      const lines = text.trim().split("\n");
      assertEquals(lines[0], "1000");
      assertEquals(lines[1].split(/\s+/)[1], "0000000000000000");
      assert(lines[2].split(/\s+/)[1] !== undefined);
    } finally {
      await commandOutput("docker", { args: ["rmi", "-f", tag] });
    }
  },
);
