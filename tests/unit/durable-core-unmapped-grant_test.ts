import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runDurableCoreProof } from "../../scripts/prove-durable-core.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  createGrantCheckout,
  grantProofRunner,
} from "../helpers/durable-core/grant-fixture.ts";
import { makeTempDir, makeTempDirSync } from "../helpers/temp.ts";

const DEV_CONTAINER_UID = 65534;
const LAUNCHER_REFUSED = 70;
const ACL_UNAVAILABLE = 3;
const ACL_PROBE = [
  'const { spawnSync } = require("node:child_process");',
  'require("node:fs").writeFileSync("acl-probe", "");',
  "const ok = (command, args) => spawnSync(command, args).status === 0;",
  'const granted = ok("setfacl", ["-m", "u:" + process.getuid() + ":r", "acl-probe"]);',
  `process.exit(granted && ok("getfacl", ["-p", "acl-probe"]) ? 0 : ${ACL_UNAVAILABLE});`,
].join("\n");

function repositoryPath(path: string): string {
  return fileURLToPath(new URL(`../../${path}`, import.meta.url));
}

function isMappedHere(uid: number): boolean {
  return readFileSync("/proc/self/uid_map", "utf8").trim().split("\n")
    .some((line) => {
      const [first, , count] = line.trim().split(/\s+/).map(Number);
      return uid >= first! && uid < first! + count!;
    });
}

function runWhereUidIsUnmapped(
  workDirectory: string,
  uid: number,
  nodeArguments: readonly string[],
) {
  const child = [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    ...nodeArguments,
  ];
  const environment = {
    PATH: process.env.PATH ?? "",
    HOME: workDirectory,
    TMPDIR: workDirectory,
    XDG_RUNTIME_DIR: workDirectory,
  };
  const options = {
    cwd: workDirectory,
    env: environment,
    encoding: "utf8",
  } as const;
  if (!isMappedHere(uid)) return spawnSync("node", child, options);
  const bwrap = process.env.BAKERY_WORKER_BWRAP;
  return spawnSync(
    repositoryPath("infra/exec-boundary/launch.sh"),
    [
      ...(bwrap ? ["--bwrap", bwrap] : []),
      "--ro-root",
      "--proc",
      "--ro",
      repositoryPath(""),
      "--rw",
      workDirectory,
      "--cwd",
      workDirectory,
      ...Object.keys(environment).flatMap((name) => ["--env", name]),
      "--",
      process.execPath,
      ...child,
    ],
    options,
  );
}

function missingSandboxCapability(uid: number): string | false {
  if (!existsSync("/proc/self/uid_map")) {
    return "this host has no Linux user namespaces";
  }
  const workDirectory = realpathSync(
    makeTempDirSync({ prefix: "bakery-acl-probe-" }),
  );
  const probe = runWhereUidIsUnmapped(workDirectory, uid, ["-e", ACL_PROBE]);
  if (probe.status === LAUNCHER_REFUSED) {
    return "bubblewrap with user namespaces is not available on this host";
  }
  if (probe.status === ACL_UNAVAILABLE) {
    return "setfacl and getfacl with POSIX ACLs are not available on this host";
  }
  return false;
}

test(
  "a grant to a uid the sandbox does not map is skipped and permissions are restored",
  { skip: missingSandboxCapability(DEV_CONTAINER_UID) },
  async () => {
    const workDirectory = await realpath(
      await makeTempDir({ prefix: "bakery-unmapped-grant-" }),
    );
    const run = runWhereUidIsUnmapped(workDirectory, DEV_CONTAINER_UID, [
      repositoryPath("tests/helpers/durable-core/unmapped-grant.child.ts"),
      workDirectory,
      String(DEV_CONTAINER_UID),
    ]);
    assertEquals(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as {
      error: string;
      refusals: string[];
      aclBefore: string;
      aclAfter: string;
    };
    assertEquals(report.error, "DURABLE_CORE_DEV_CONTAINER_HEALTH_FAILED");
    assert(report.refusals.length > 0, "setfacl never refused the grant");
    assert(
      report.refusals.every((text) => text.includes("Invalid argument")),
      report.refusals.join(""),
    );
    assert(report.aclBefore.length > 0);
    assertEquals(report.aclAfter, report.aclBefore);
  },
);

test("a refused grant to a mapped uid still fails the proof", async () => {
  const workDirectory = await realpath(
    await makeTempDir({ prefix: "bakery-mapped-grant-" }),
  );
  const root = join(workDirectory, "checkout");
  await createGrantCheckout(root);
  const runner = grantProofRunner(
    process.getuid!(),
    (command, args) => {
      const refused = command === "setfacl" && args.includes("-m");
      return Promise.resolve({
        success: !refused,
        code: refused ? 1 : 0,
        stdout: command === "stat" ? "700\n" : "acl\n",
        stderr: "",
      });
    },
  );
  await assertRejects(
    () =>
      runDurableCoreProof({
        root,
        proofDirectory: join(workDirectory, "proof"),
        runner,
      }),
    Error,
    "DURABLE_CORE_PERMISSION_GRANT_FAILED",
  );
});
