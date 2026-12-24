import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  readWorkerLaunchPermissions,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../../apps/worker/src/config.ts";
import { readdir, readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
  "utf8",
);

const allowlist = new Set(
  /^worker_environment_names='([^']*)'$/m.exec(script)?.[1]?.split(",") ?? [],
);

test("every worker runtime variable passes the launch env allowlist", () => {
  assert(allowlist.size > 0, "run-worker.sh has no worker_environment_names");
  for (const name of WORKER_RUNTIME_ENVIRONMENT_NAMES) {
    assert(allowlist.has(name), `run-worker.sh omits ${name}`);
  }
});

test("a linked worker may read its starter and its pinned build key", {
  skip: process.platform !== "linux",
}, () => {
  const grants = readWorkerLaunchPermissions({
    BAKERY_ENV: "production",
    BAKERY_SERVER_URL: "https://bakery.example.test",
    BAKERY_WORKER_STATE_DIR: "/var/lib/bakery-worker/state",
    BAKERY_WORKER_START: "/usr/lib/bakery-worker/bakery-worker-start",
    BAKERY_WORKER_BUILD_TRUST: "/etc/bakery-worker/build-trust.json",
  }, "/workspace");
  assertEquals(
    [
      "/var/lib/bakery-worker",
      "/usr/lib/bakery-worker/bakery-worker-start",
      "/etc/bakery-worker/build-trust.json",
    ].filter((path) => !grants.read.includes(path)),
    [],
  );
});

test(
  "a worker not started by the starter gets no grant on its state folder's parent",
  {
    skip: process.platform !== "linux",
  },
  () => {
    const grants = readWorkerLaunchPermissions({
      BAKERY_ENV: "production",
      BAKERY_SERVER_URL: "https://bakery.example.test",
      BAKERY_WORKER_STATE_DIR: "/home/ana/state",
    }, "/workspace");
    assert(!grants.read.includes("/home/ana"));
    assert(!grants.write.includes("/home/ana/staging"));
  },
);

test("a worker run from a source checkout may read, and the compose worker may mount, every package its own code imports", async () => {
  const sources = new URL("../../apps/worker/src/", import.meta.url);
  const imported = new Set<string>();
  for (const name of await readdir(sources)) {
    if (!name.endsWith(".ts")) continue;
    const text = await readFile(new URL(name, sources), "utf8");
    for (
      const match of text.matchAll(
        /from "\.\.\/\.\.\/\.\.\/packages\/([^/"]+)\//g,
      )
    ) {
      imported.add(match[1]!);
    }
  }
  assert(imported.size > 0, "no worker source imports a sibling package");
  const grants = readWorkerLaunchPermissions({
    BAKERY_ENV: "production",
    BAKERY_SERVER_URL: "https://bakery.example.test",
    BAKERY_WORKER_STATE_DIR: "/var/lib/bakery-worker/state",
  }, "/workspace");
  const composeFile = await readFile(
    new URL("../../infra/compose.yaml", import.meta.url),
    "utf8",
  );
  const compose = /^ {2}worker:\n[\s\S]*?(?=^ {2}\S)/m.exec(composeFile)?.[0] ??
    "";
  assert(
    compose.includes("worker-state:"),
    "the worker service block was not found",
  );
  assertEquals(
    [...imported].filter((name) =>
      !compose.includes(`../packages/${name}:/workspace/packages/${name}:ro`)
    ).sort(),
    [],
  );
  assertEquals(
    [...imported].filter((name) =>
      !grants.read.includes(`/workspace/packages/${name}`)
    ).sort(),
    [],
  );
});

test("the operator Bubblewrap the launcher chooses is granted to the worker run allowlist", () => {
  const grants = readWorkerLaunchPermissions({
    BAKERY_ENV: "production",
    BAKERY_SERVER_URL: "https://bakery.example.test",
    BAKERY_WORKER_STATE_DIR: "/var/lib/bakery-worker/state",
    BAKERY_WORKER_BWRAP: "/usr/lib/bakery-worker/bwrap",
  }, "/workspace");
  assert(grants.run.includes("/usr/lib/bakery-worker/bwrap"));
  assert(grants.read.includes("/usr/lib/bakery-worker/bwrap"));
});

test("the launcher picks its Bubblewrap before it asks for the worker grants", () => {
  const exported = script.indexOf(
    'export BAKERY_WORKER_BWRAP="${worker_bwrap}"',
  );
  const granted = script.indexOf("scripts/worker-permissions.ts");
  const captured = script.indexOf('environment_values+=("${name}=${!name}")');
  assert(exported > 0 && granted > 0 && captured > 0);
  assert(exported < captured);
  assert(captured < granted);
});
