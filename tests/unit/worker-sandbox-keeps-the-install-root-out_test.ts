import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readWorkerLaunchPermissions } from "../../apps/worker/src/config.ts";
import { boundaryArgs } from "../../apps/worker/src/plugin-job-bwrap.ts";
import {
  installRootOf,
  installRootSecretPaths,
  workerOwnedPaths,
} from "../../apps/worker/src/plugin-job-select.ts";

const ROOT = "/var/lib/bakery-worker";
const STATE = ROOT + "/state";

const linkedService = {
  BAKERY_SERVER_URL: "https://bakery.example.test",
  BAKERY_ENV: "production",
  BAKERY_WORKER_STATE_DIR: STATE,
  BAKERY_WORKER_START: "/usr/lib/bakery-worker/bakery-worker-start",
  BAKERY_WORKER_BUILD_TRUST: "/etc/bakery-worker/build-trust.json",
};

const under = (path: string, root: string) =>
  path === root || path.startsWith(root + "/");

test(
  "the worker sandbox can write only the state, staging and candidate folders of its install root",
  {
    skip: process.platform !== "linux",
  },
  () => {
    const permissions = readWorkerLaunchPermissions(
      linkedService,
      "/workspace",
    );
    const installWrites = permissions.write.filter((path) => under(path, ROOT));
    assertEquals(installWrites.sort(), [
      ROOT + "/candidate",
      ROOT + "/staging",
      STATE,
    ]);
    for (
      const fixed of [
        ROOT,
        ROOT + "/trust",
        ROOT + "/trust/build-trust.json",
        ROOT + "/bakery-worker-start",
        ROOT + "/releases",
        ROOT + "/current",
      ]
    ) {
      assert(
        !permissions.write.some((path) => under(fixed, path)),
        fixed + " must not be writable inside the worker sandbox",
      );
    }
    assert(permissions.read.includes(ROOT));
    assertEquals(permissions.run.filter((path) => under(path, ROOT)), [
      ROOT + "/candidate/bakery-worker",
    ]);
  },
);

test("plugin job sandboxes hide the whole install root", () => {
  const hidden = workerOwnedPaths({
    stateDir: STATE,
    registrationPath: STATE + "/registration.json",
    spoolPath: STATE + "/spool",
    installRoot: installRootOf(STATE),
  });
  assert(hidden.includes(ROOT));
  const args = boundaryArgs({ hide: hidden, stat: () => "dir" });
  const tmpfs = args.flatMap((arg, at) =>
    args[at - 1] === "--tmpfs" ? [arg] : []
  );
  assert(tmpfs.includes(ROOT));
  const bound = args.flatMap((arg, at) =>
    args[at - 2] === "--bind" || args[at - 2] === "--ro-bind" ? [arg] : []
  );
  assert(!bound.some((path) => under(path, ROOT)));
});

test("native step sandboxes treat every install file as a secret they may not mount", () => {
  const secrets = installRootSecretPaths(STATE);
  for (
    const entry of [
      "releases",
      "staging",
      "candidate",
      "trust",
      "current",
      "bakery-worker-start",
      "worker.env",
      "previous-release.json",
      "root-setup.json",
    ]
  ) assert(secrets.includes(ROOT + "/" + entry), entry);
  assert(!secrets.some((path) => under(path, STATE)));
  assert(!secrets.some((path) => under(path, ROOT + "/workspace")));
  assertEquals(installRootSecretPaths("/home/someone/.bakery/worker"), []);
  assertEquals(installRootOf("/home/someone/.bakery/worker"), undefined);
});
