import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  allowRunFor,
  describeAllowRun,
  REFUSED_BASENAMES,
} from "../../scripts/ci/lane-allow-run.ts";

// #259: Deno checks a run grant against the spawned path only, so a lane that
// is granted a shell can run anything on the rig host, which shares the owner's
// account. These pin each lane's exact grant, so any addition is a reviewed
// change here, and refuse the programs that run arbitrary commands.

const DENO = "/opt/deno/bin/deno";
const launcher = (name: string) => `/repo/infra/server-exec/${name}`;
const TSC = "/repo/node_modules/.pnpm/typescript/lib/tsc";
const context = {
  denoBinary: DENO,
  serverLauncher: launcher,
  typescriptCompiler: TSC,
  workerLaunchers: [
    "/repo/apps/worker/scripts/run-worker.sh",
    "/repo/infra/exec-boundary/launch.sh",
  ],
};
// Written out, not read from the module: dropping or adding a bare-grant lane
// there must fail here.
const BARE_LANES = [
  "rails",
  "integration",
  "recovery",
  "security",
  "e2e",
  "connected",
  "native",
];
const LANES = [
  "rails",
  "unit",
  "provider",
  "contract",
  "integration",
  "recovery",
  "security",
  "e2e",
  "connected",
  "native",
  "r2",
];

const grant = (lane: string, providerRealCli = false) =>
  allowRunFor(lane, { ...context, providerRealCli });

test("each lane's --allow-run is pinned exactly", () => {
  assertEquals(grant("unit"), {
    kind: "list",
    entries: [
      "zip",
      "unzip",
      "node",
      "git",
      "/usr/bin/git",
      "/usr/bin/stat",
      "/usr/bin/prlimit",
      "/usr/bin/setsid",
      "/usr/bin/kill",
      "/usr/bin/flock",
      "/repo/infra/server-exec/git.mjs",
      "/repo/infra/server-exec/draft-systemd.mjs",
      "/repo/infra/server-exec/dispatch.sh",
      TSC,
      "/repo/apps/worker/scripts/run-worker.sh",
      "/repo/infra/exec-boundary/launch.sh",
      DENO,
    ],
  });
  assertEquals(grant("provider"), {
    kind: "list",
    entries: [
      "git",
      "/usr/bin/git",
      "/usr/bin/setsid",
      "/usr/bin/kill",
      "/usr/bin/flock",
    ],
  });
  assertEquals(grant("contract"), { kind: "list", entries: ["node"] });
  assertEquals(grant("r2"), { kind: "none" });
  for (const lane of BARE_LANES) {
    assertEquals(grant(lane), { kind: "any" }, lane);
  }
  // The owner's opt-in for a real harness CLI widens the provider lane, and
  // nothing else.
  assertEquals(grant("provider", true), { kind: "any" });
  assertEquals(grant("unit", true), grant("unit"));
  assertEquals(grant("contract", true), grant("contract"));
});

test("every known lane has a decision, and the bare-grant lanes are the ones that run a real stack", () => {
  for (const lane of LANES) assert(grant(lane) !== undefined, lane);
  assertEquals(
    LANES.filter((lane) => grant(lane).kind === "any").sort(),
    [...BARE_LANES].sort(),
  );
});

test("no lane's list names a shell, env, deno or systemd-run", () => {
  for (const lane of LANES) {
    const result = grant(lane);
    if (result.kind !== "list") continue;
    for (const entry of result.entries) {
      if (entry === DENO) continue;
      const base = entry.split("/").at(-1) ?? entry;
      assert(
        !(REFUSED_BASENAMES as readonly string[]).includes(base),
        `${lane} grants ${entry}, which runs an arbitrary command`,
      );
    }
  }
});

test("the refused names include the programs the issue lists", () => {
  for (const name of ["sh", "bash", "env", "deno", "systemd-run"]) {
    assert((REFUSED_BASENAMES as readonly string[]).includes(name), name);
  }
});

test("the lane's grant is described as all, a pinned list, or none", () => {
  const spelled = (lane: string) => describeAllowRun(grant(lane));
  assertEquals(spelled("rails"), "(all)");
  assertEquals(spelled("native"), "(all)");
  assertEquals(spelled("r2"), "(none)");
  assertEquals(spelled("contract"), "node");
  assertEquals(
    spelled("provider"),
    "git,/usr/bin/git,/usr/bin/setsid,/usr/bin/kill,/usr/bin/flock",
  );
  assertEquals(
    spelled("unit"),
    [
      "zip",
      "unzip",
      "node",
      "git",
      "/usr/bin/git",
      "/usr/bin/stat",
      "/usr/bin/prlimit",
      "/usr/bin/setsid",
      "/usr/bin/kill",
      "/usr/bin/flock",
      "/repo/infra/server-exec/git.mjs",
      "/repo/infra/server-exec/draft-systemd.mjs",
      "/repo/infra/server-exec/dispatch.sh",
      TSC,
      "/repo/apps/worker/scripts/run-worker.sh",
      "/repo/infra/exec-boundary/launch.sh",
      DENO,
    ].join(","),
  );
});

test("only the unit lane is granted the host deno, which the deno.check.v1 inspection probes", () => {
  const granting = LANES.filter((lane) => {
    const result = grant(lane);
    return result.kind === "list" && result.entries.includes(DENO);
  });
  assertEquals(granting, ["unit"]);
});
