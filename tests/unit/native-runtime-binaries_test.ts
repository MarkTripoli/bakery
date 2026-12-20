import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  NativeBinaryError,
  type NativeBinaryProbe,
  resolveNativeBwrap,
  resolveNativeNode,
} from "../../packages/contracts/src/native-runtime-binaries.ts";
import {
  NATIVE_RUNTIME_REQUIRED_EXECUTABLES,
  NATIVE_RUNTIME_TOOL_EXECUTABLES,
} from "../../packages/contracts/src/native-runtime-tools.ts";
type Entry = { file?: boolean; mode?: number; executable?: boolean };

function probeOf(
  entries: Record<string, Entry>,
  links: Record<string, string> = {},
): NativeBinaryProbe {
  const real = (path: string) => links[path] ?? path;
  return {
    realpath: (path) => {
      const target = real(path);
      return target in entries
        ? Promise.resolve(target)
        : Promise.reject(new Error("ENOENT"));
    },
    stat: (path) => {
      const entry = entries[path];
      return entry
        ? Promise.resolve({
          isFile: entry.file ?? true,
          mode: entry.mode ?? 0o755,
        })
        : Promise.reject(new Error("ENOENT"));
    },
    isExecutable: (path) => Promise.resolve(entries[path]?.executable ?? true),
  };
}

async function failure(promise: Promise<unknown>): Promise<NativeBinaryError> {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof NativeBinaryError, "expected NativeBinaryError");
    return error;
  }
  throw new Error("expected a failure");
}

test("the Node setting wins over PATH and the fallback", async () => {
  const probe = probeOf({
    "/home/ana/.nvm/bin/node": {},
    "/usr/local/bin/node": {},
    "/usr/bin/node": {},
  });
  assertEquals(
    await resolveNativeNode({
      BAKERY_NODE: "/home/ana/.nvm/bin/node",
      PATH: "/usr/local/bin",
    }, probe),
    { path: "/home/ana/.nvm/bin/node", source: "setting" },
  );
});

test("without a setting Node comes from PATH, then from /usr/bin/node", async () => {
  const probe = probeOf({ "/opt/node/bin/node": {}, "/usr/bin/node": {} });
  assertEquals(
    await resolveNativeNode({ PATH: "relative:/opt/node/bin:/usr/bin" }, probe),
    { path: "/opt/node/bin/node", source: "path" },
  );
  assertEquals(
    await resolveNativeNode({ PATH: "/missing" }, probe),
    { path: "/usr/bin/node", source: "fallback" },
  );
});

test("Node under a home directory works with no /usr/bin/node", async () => {
  const probe = probeOf({ "/home/ana/.local/share/mise/node/bin/node": {} });
  assertEquals(
    await resolveNativeNode({
      PATH: "/usr/bin:/home/ana/.local/share/mise/node/bin",
    }, probe),
    { path: "/home/ana/.local/share/mise/node/bin/node", source: "path" },
  );
});

test("a missing Node names the setting that fixes it", async () => {
  const error = await failure(
    resolveNativeNode({ PATH: "/usr/bin" }, probeOf({})),
  );
  assertEquals(error.setting, "BAKERY_NODE");
  assert(error.message.includes("BAKERY_NODE"));
});

test("a set Node that is not an executable regular file is refused", async () => {
  const probe = probeOf({
    "/x/node": { executable: false },
    "/x/dir": { file: false },
    "/usr/bin/node": {},
  });
  await failure(resolveNativeNode({ BAKERY_NODE: "/x/node" }, probe));
  await failure(resolveNativeNode({ BAKERY_NODE: "/x/dir" }, probe));
  await failure(resolveNativeNode({ BAKERY_NODE: "/x/absent" }, probe));
  await failure(resolveNativeNode({ BAKERY_NODE: "node" }, probe));
});

test("a non-executable file on PATH is skipped", async () => {
  const probe = probeOf({
    "/a/node": { executable: false },
    "/b/node": {},
  });
  assertEquals(
    await resolveNativeNode({ PATH: "/a:/b" }, probe),
    { path: "/b/node", source: "path" },
  );
});

test("a symlink resolves to its real path", async () => {
  const probe = probeOf(
    { "/home/ana/versions/24/bin/node": {} },
    { "/home/ana/bin/node": "/home/ana/versions/24/bin/node" },
  );
  assertEquals(
    await resolveNativeNode({ BAKERY_NODE: "/home/ana/bin/node" }, probe),
    { path: "/home/ana/versions/24/bin/node", source: "setting" },
  );
  assertEquals(
    await resolveNativeNode({ PATH: "/home/ana/bin" }, probe),
    { path: "/home/ana/versions/24/bin/node", source: "path" },
  );
});

test("a group or world writable Node is trusted only when set explicitly", async () => {
  const probe = probeOf({
    "/w/node": { mode: 0o775 },
    "/usr/bin/node": { mode: 0o757 },
  });
  await failure(resolveNativeNode({ PATH: "/w" }, probe));
  await failure(resolveNativeNode({}, probe));
  assertEquals(
    await resolveNativeNode({ BAKERY_NODE: "/w/node" }, probe),
    { path: "/w/node", source: "setting" },
  );
});

test("the Bubblewrap setting is honoured", async () => {
  const probe = probeOf({ "/home/ana/bwrap": {}, "/usr/bin/bwrap": {} });
  assertEquals(
    await resolveNativeBwrap({ BAKERY_WORKER_BWRAP: "/home/ana/bwrap" }, probe),
    { path: "/home/ana/bwrap", source: "setting" },
  );
});

test("Bubblewrap defaults to /usr/bin/bwrap and ignores PATH", async () => {
  const probe = probeOf({ "/x/bwrap": {}, "/usr/bin/bwrap": {} });
  assertEquals(
    await resolveNativeBwrap({ PATH: "/x" }, probe),
    { path: "/usr/bin/bwrap", source: "fallback" },
  );
});

test("an invalid Bubblewrap path is rejected and names its setting", async () => {
  const probe = probeOf({ "/usr/bin/bwrap": {}, "/d": { file: false } });
  for (const value of ["/nope/bwrap", "/d", "bwrap"]) {
    const error = await failure(
      resolveNativeBwrap({ BAKERY_WORKER_BWRAP: value }, probe),
    );
    assertEquals(error.setting, "BAKERY_WORKER_BWRAP");
  }
  const absent = await failure(resolveNativeBwrap({}, probeOf({})));
  assert(absent.message.includes("BAKERY_WORKER_BWRAP"));
});

test("no runtime or link check requires a system-wide /usr/bin/node", () => {
  assert(
    !NATIVE_RUNTIME_TOOL_EXECUTABLES.some((path) => path === "/usr/bin/node"),
  );
  assert(!NATIVE_RUNTIME_REQUIRED_EXECUTABLES.includes("/usr/bin/node"));
  assert(NATIVE_RUNTIME_REQUIRED_EXECUTABLES.includes("/usr/bin/git"));
});

test("the launcher keeps an operator Bubblewrap path and passes the Node setting", async () => {
  const script = await readFile(
    new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
    "utf8",
  );
  assert(script.includes("worker_bwrap=${BAKERY_WORKER_BWRAP}"));
  assert(script.includes("worker_bwrap_chosen=1"));
  assert(script.includes('export BAKERY_WORKER_BWRAP="${worker_bwrap}"'));
  assert(/worker_environment_names='[^']*\bBAKERY_NODE\b/.test(script));
  assert(/worker_environment_names='[^']*\bBAKERY_WORKER_BWRAP\b/.test(script));
});
