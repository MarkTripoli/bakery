/**
 * The probe's sandbox is the launcher's, and the launcher's is the server's
 * (#437 slice 2).
 *
 * Two lists describe one thing: `ARTIFACT_PROBE_UNIT_PROPERTIES` is what the
 * server says it asks for, and `infra/server-exec/artifact-probe.mjs` is what
 * actually runs. A property added to one and not the other is a limit the
 * server believes it has, so this test compares them literally rather than
 * sampling the ones it remembers.
 *
 * The launcher also has to be unusable as anything but a probe: it takes one
 * UUID and nothing else, and it never runs an interpreter a caller names.
 */
import { assert, assertEquals } from "@std/assert";
import { ARTIFACT_PROBE_UNIT_PROPERTIES } from "../../apps/server/src/modules/knowledge/probe.ts";

const LAUNCHER =
  new URL("../../infra/server-exec/artifact-probe.mjs", import.meta.url)
    .pathname;
const launcher = await import(
  new URL("../../infra/server-exec/artifact-probe.mjs", import.meta.url).href
);
const uuid = "0f1e2d3c-4b5a-4968-8776-655443322110";

type ProbeHost = Record<string, (...args: string[]) => unknown>;

function probeHost(overrides: ProbeHost = {}): ProbeHost {
  return {
    uid: () => 1000,
    home: () => "/home/someone",
    runtimeDirectory: () => "",
    isDirectory: () => true,
    isSymbolicLink: () => false,
    isSocket: () => true,
    isFile: () => true,
    ownedByMe: () => true,
    executable: () => true,
    parentExecutable: () => "/opt/node/bin/node",
    launcherDirectory: () => "/checkout/infra/server-exec",
    realPath: (path: string) => path.replace("/infra/server-exec/../..", ""),
    ...overrides,
  };
}

function plan(args: string[], overrides: ProbeHost = {}) {
  return launcher.artifactProbePlan(args, probeHost(overrides));
}

function propertiesOf(args: string[]): string[] {
  return args.filter((arg) => arg.startsWith("--property="));
}

Deno.test("the probe launcher pins exactly the unit properties the server declares", () => {
  const declared = propertiesOf(launcher.unitArguments({
    unit: `bakery-artifact-probe-${uuid}`,
    repositoryRoot: "@REPO_ROOT@",
    spoolDirectory: "@SPOOL_DIR@",
  }));
  for (const property of ARTIFACT_PROBE_UNIT_PROPERTIES) {
    assert(declared.includes(property), `launcher is missing ${property}`);
  }
  assertEquals(
    declared.length,
    ARTIFACT_PROBE_UNIT_PROPERTIES.length,
    "the launcher sets a property the server does not declare",
  );
});

Deno.test("the unit starts where the worker's imports resolve, from a path it computes", () => {
  const result = plan([uuid], {
    runtimeDirectory: () => "/elsewhere",
    home: () => "/elsewhere",
  });
  assertEquals(result.repositoryRoot, "/checkout");
  assert(
    result.unitArguments.includes("--property=WorkingDirectory=/checkout"),
    "the unit is pinned to the root derived from the launcher's own path",
  );
  assertEquals(
    result.unitArguments.filter((arg: string) =>
      arg.startsWith("--property=WorkingDirectory=")
    ).length,
    1,
  );
  assertEquals(
    result.worker,
    "/checkout/infra/server-exec/../../apps/server/src/modules/knowledge/probe-worker.ts",
  );
});

Deno.test("the probe sandbox has no network and no writable system", async () => {
  const properties: string[] = [...launcher.PROBE_UNIT_PROPERTIES];
  for (
    const required of [
      "--property=PrivateNetwork=yes",
      "--property=MemoryMax=",
      "--property=RuntimeMaxSec=",
      "--property=NoNewPrivileges=yes",
      "--property=ProtectSystem=strict",
    ]
  ) {
    assert(properties.some((value) => value.startsWith(required)), required);
  }
  const { ARTIFACT_PROBE_MEMORY_MAX_BYTES, ARTIFACT_PROBE_TIMEOUT_MS } =
    await import("@bakery/contracts/artifact-probe");
  assert(
    properties.includes(
      `--property=MemoryMax=${ARTIFACT_PROBE_MEMORY_MAX_BYTES}`,
    ),
  );
  assert(
    properties.includes(
      `--property=RuntimeMaxSec=${ARTIFACT_PROBE_TIMEOUT_MS / 1000}s`,
    ),
  );
});

Deno.test("the probe launcher refuses anything but one UUID", async () => {
  for (
    const args of [
      [],
      [uuid, `--spool-dir=/srv/spool`, "extra"],
      ["not-a-uuid"],
      [uuid.toUpperCase()],
      [`${uuid}x`],
      [uuid, "--allow-all"],
    ]
  ) {
    assertEquals(plan(args), { exit: 64 }, JSON.stringify(args));
  }
  const result = plan([uuid]);
  assertEquals(result.command, "/usr/bin/systemd-run");
  assertEquals(
    result.unitArguments.slice(0, 6),
    [
      "--collect",
      "--user",
      "--pipe",
      "--wait",
      "--quiet",
      `--unit=bakery-artifact-probe-${uuid}`,
    ],
    "the units are collected when they exit",
  );
  assertEquals(
    launcher.workerArguments({
      node: "/opt/node/bin/node",
      repositoryRoot: "/checkout",
      permission: ["--allow-fs-read=/blob"],
      worker: "/w.ts",
    }),
    [
      "/opt/node/bin/node",
      "--permission",
      "--allow-fs-read=/checkout/apps/server/src/modules/knowledge",
      "--allow-fs-read=/checkout/apps/server/node_modules",
      "--allow-fs-read=/checkout/packages/contracts",
      "--allow-fs-read=/checkout/node_modules/.pnpm",
      "--allow-fs-read=/checkout/docs/technical-design/api-catalog.json",
      "--allow-fs-read=/blob",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "/w.ts",
    ],
  );
  assertEquals(result.env, {
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    LC_ALL: "C",
  });
  assertEquals(
    launcher.workerPermission('{"selfTest":"network"}', "/checkout"),
    [],
    "the network question is answered by the unit, so the worker gets no grant",
  );
  assertEquals(
    launcher.workerPermission('{"selfTest":"filesystem"}', "/checkout"),
    ["--allow-fs-write=/checkout/.bakery-probe-filesystem-self-test"],
  );
  assertEquals(
    launcher.workerPermission('{"path":"/blob","sizeBytes":3}', "/checkout"),
    ["--allow-fs-read=/blob"],
  );
  for (
    const frame of [
      "",
      '{"sizeBytes":3}',
      '{"path":"/a\\"b","sizeBytes":3}',
      '{"path":"/a\\\\b","sizeBytes":3}',
      '{"path":"","sizeBytes":3}',
    ]
  ) {
    assertEquals(
      launcher.workerPermission(frame, "/checkout"),
      undefined,
      frame,
    );
  }
  const source = await Deno.readTextFile(LAUNCHER);
  assert(
    !/--allow-all|\s-A\s|eval|shell\s*:|execSync|execFile/.test(source),
    "no blanket permission",
  );
  assertEquals(
    source.split("\n").filter((line) => line.includes("--allow-")).length,
    3,
    "the module reads plus one permission per question: read a path, write the canary",
  );
  assert(!source.includes("--allow-net"), "the unit owns the network");
  assert(!source.includes("--allow-child-process"));
  assertEquals(source.match(/\bspawn\(/g)?.length, 1);
  assert(source.includes("child.stdin.end(frame)"), "the frame is handed on");
});

Deno.test("the launcher refuses a spool it cannot honestly grant", async () => {
  const run = async (arg: string) => {
    const result = await new Deno.Command(LAUNCHER, {
      args: [uuid, arg],
      stdout: "null",
      stderr: "null",
    }).output();
    return result.code;
  };
  assertEquals(await run("--spool-dir=/tmp/spool"), 64, "under /tmp");
  assertEquals(await run("--spool-dir=/var/tmp/spool"), 64, "under /var/tmp");
  assertEquals(await run(`--spool-dir=${Deno.env.get("HOME")}/spool`), 64);
  assertEquals(await run(`--spool-dir=${Deno.cwd()}/absent`), 64, "absent");
  assertEquals(await run("--spool-dir=relative/spool"), 64);
  assertEquals(await run("--allow-all"), 64);
  assertEquals(
    plan([uuid, "--spool-dir=/srv/spool"], { isSymbolicLink: () => true }),
    { exit: 64 },
    "a symbolic link",
  );
  assertEquals(
    plan([uuid, "--spool-dir=/srv/spool"], { isDirectory: () => false }),
    { exit: 64 },
    "not a directory",
  );
  assertEquals(
    plan([uuid, "--spool-dir=/nonexistent/spool"], { home: () => "" }),
    { exit: 64 },
    "an empty HOME refuses /nonexistent",
  );
});

Deno.test("the launcher names the spool directory in the unit", () => {
  const granted = plan([uuid, "--spool-dir=/srv/spool"]);
  assertEquals(
    propertiesOf(granted.unitArguments).filter((arg) =>
      arg.startsWith("--property=ReadOnlyPaths=")
    ),
    ["--property=ReadOnlyPaths=/srv/spool"],
    "the grant names the directory the server configured",
  );
  assertEquals(
    propertiesOf(plan([uuid]).unitArguments).filter((arg) =>
      arg.startsWith("--property=ReadOnlyPaths=")
    ),
    [],
    "the grant is only made when there is a spool",
  );
});

Deno.test("a host without a user bus reports the sandbox as unavailable", async () => {
  assertEquals(plan([uuid], { isSocket: () => false }), { exit: 69 });
  assertEquals(plan([uuid], { executable: () => false }), { exit: 69 });
  assertEquals(
    plan([uuid], { isSocket: () => false, parentExecutable: () => "/bin/sh" }),
    { exit: 69 },
    "the host is reported before the parent",
  );
  const bus = Deno.build.os === "linux" &&
    await Deno.stat(`/run/user/${Deno.uid()}/bus`).then(() => true).catch(
      () => false,
    );
  if (bus) return;
  const result = await new Deno.Command(LAUNCHER, {
    args: [uuid],
    stdout: "null",
    stderr: "null",
  }).output();
  assertEquals(result.code, 69);
});

Deno.test("the launcher runs only under a Node parent, with its worker present", () => {
  assertEquals(plan([uuid], { parentExecutable: () => "/usr/bin/deno" }), {
    exit: 70,
  });
  assertEquals(
    plan([uuid], { parentExecutable: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(plan([uuid], { isFile: () => false }), { exit: 70 });
  assertEquals(
    plan([uuid], { realPath: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(
    plan([uuid], { launcherDirectory: () => undefined as unknown as string }),
    { exit: 70 },
  );
  assertEquals(plan([uuid], { uid: () => "" }), { exit: 70 });
  assertEquals(
    plan([uuid], {
      runtimeDirectory: () => "/run/other",
      ownedByMe: () => false,
    }).env.XDG_RUNTIME_DIR,
    "/run/user/1000",
    "a runtime directory this user does not own is not trusted",
  );
  assertEquals(
    plan([uuid], { runtimeDirectory: () => "/run/mine" }).env
      .DBUS_SESSION_BUS_ADDRESS,
    "unix:path=/run/mine/bus",
  );
});
