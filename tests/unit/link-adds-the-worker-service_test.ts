import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemServiceRunner } from "../../packages/worker-bootstrap/src/process-main.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  BUILD_TRUST_MISSING_EXIT,
  BWRAP_MISSING_EXIT,
  LINK_LINUX_ROOT,
  linkServiceSpec,
  linuxLinkScript,
  macLinkService,
  MISSING_TOOL_EXIT_BASE,
  NAMESPACES_REFUSED_EXIT,
  SYSTEMD_TOO_OLD_EXIT,
} from "../../packages/worker-bootstrap/src/service-link.ts";
import {
  type ServiceRunner,
  startLinkedService,
} from "../../packages/worker-bootstrap/src/service-start.ts";
import { LinkStepFailed } from "../../packages/worker-bootstrap/src/link.ts";
import type { PairingBinding } from "../../packages/worker-bootstrap/src/pairing.ts";
import { NATIVE_RUNTIME_REQUIRED_EXECUTABLES } from "../../packages/contracts/src/native-runtime-tools.ts";
import { GIT_EXECUTABLE } from "../../apps/worker/src/git-executable.ts";
import {
  ROOT_SETUP_PATH,
  workerBwrapProfile,
  workerBwrapRemoveScript,
  workerBwrapService,
  workerBwrapWatch,
} from "../../packages/worker-bootstrap/src/service-bwrap.ts";

const BINDING: PairingBinding = {
  version: 1,
  serverOrigin: "https://bakery.example",
  organizationName: "Fixture Org",
  name: "build-box-01",
  os: "linux",
  architecture: "arm64",
  slots: 2,
  capabilities: ["git", "claude"],
  boundAt: "2026-11-28T00:00:00.000Z",
  enrollmentId: "link",
};

const SOURCE = "/home/ana/.local/share/bakery-worker";
const NODE = "/usr/local/bin/node";

function fakeRunner(codes: number[] = [], existing: readonly string[] = []) {
  const runs: (readonly string[])[] = [];
  const files: { path: string; text: string; mode: number }[] = [];
  const directories: string[] = [];
  const removed: string[] = [];
  const moved: [string, string][] = [];
  const present = new Set<string>(existing);
  const runner: ServiceRunner = {
    run: (argv) => {
      runs.push(argv);
      return Promise.resolve(codes.shift() ?? 0);
    },
    writeFile: (path, text, mode) => {
      files.push({ path, text, mode });
      return Promise.resolve();
    },
    makeDirectory: (path) => {
      directories.push(path);
      return Promise.resolve();
    },
    remove: (path) => {
      removed.push(path);
      present.delete(path);
      return Promise.resolve();
    },
    move: (from, to) => {
      moved.push([from, to]);
      if (present.delete(from)) present.add(to);
      return Promise.resolve();
    },
    exists: (path) => Promise.resolve(present.has(path)),
  };
  return { runner, runs, files, directories, removed, moved, present };
}

test("the Linux service is one sudo script: account, root, worker, settings, unit, start", () => {
  const script = linuxLinkScript(BINDING, SOURCE, NODE);
  const lines = script.split("\n");
  assertEquals(lines[0], "set -eu");
  assert(
    script.includes(
      "useradd --system --user-group --home-dir '/var/lib/bakery-worker' --shell /usr/sbin/nologin bakery-worker",
    ),
  );
  assert(
    script.includes(
      `cp -a '${SOURCE}'/releases '${SOURCE}'/current '${SOURCE}/pairing.json' '${SOURCE}/enrollment-token' '/var/lib/bakery-worker'/`,
    ),
  );
  assert(
    script.includes(
      "chown -R bakery-worker:bakery-worker '/var/lib/bakery-worker'",
    ),
  );
  assert(
    script.includes(
      "install -m 0600 -o bakery-worker -g bakery-worker /dev/stdin '/var/lib/bakery-worker/worker.env'",
    ),
  );
  assert(
    script.includes(
      "install -m 0644 -o root -g root /dev/stdin '/etc/systemd/system/bakery-worker.service'",
    ),
  );
  assert(script.includes("BAKERY_SERVER_URL=https://bakery.example"));
  assert(script.includes(`BAKERY_NODE=${NODE}`));
  const check = lines.indexOf(
    `runuser -u bakery-worker -- '${NODE}' --version >/dev/null 2>&1 || exit 69`,
  );
  assert(check > 0);
  assert(
    check < lines.findIndex((line) => line.startsWith("install --directory")),
    "an unusable node stops the script before anything is written",
  );
  assert(
    script.includes("BAKERY_WORKER_STATE_DIR=/var/lib/bakery-worker/state"),
  );
  assert(
    script.includes(
      "BAKERY_WORKER_AGENT_WORKSPACE=/var/lib/bakery-worker/workspace",
    ),
  );
  assert(!script.includes("BAKERY_CLAUDE_HARNESS"));
  assert(script.includes("User=bakery-worker"));
  assertEquals(lines.slice(-4), [
    "systemctl daemon-reload",
    "systemctl enable bakery-worker",
    "systemctl restart bakery-worker",
    "",
  ]);
  assert(
    !script.includes("K7QM"),
    "the link code is copied as a file, never written in the script",
  );
});

test("the script writes the worker's Bubblewrap profile and refresh units for its own account", () => {
  const script = linuxLinkScript(BINDING, SOURCE, NODE);
  for (
    const text of [
      workerBwrapProfile(),
      workerBwrapService("bakery-worker"),
      workerBwrapWatch(),
      workerBwrapRemoveScript(),
    ]
  ) assert(script.includes(text), text);
  assert(
    workerBwrapService("bakery-worker").includes(
      "-m 0750 -o root -g bakery-worker /usr/bin/bwrap",
    ),
  );
});

test("the script records the level of the root step, owned by root after the chown", () => {
  const lines = linuxLinkScript(BINDING, SOURCE, NODE).split("\n");
  const chown = lines.findIndex((line) => line.startsWith("chown -R"));
  const record = lines.findIndex((line) =>
    line.startsWith(
      `install -m 0644 -o root -g root /dev/stdin '${ROOT_SETUP_PATH}'`,
    )
  );
  assert(record > chown && chown > 0);
  assertEquals(lines[record + 1], '{"level":1}');
});

test("the CI runners are provisioned with the same profile and refresh units", async () => {
  const files = new URL("../../scripts/ops/ci-runner/files/", import.meta.url);
  const read = (name: string) => readFile(new URL(name, files), "utf8");
  assertEquals(await read("bakery-worker-bwrap"), workerBwrapProfile());
  assertEquals(
    await read("bakery-worker-bwrap.service"),
    workerBwrapService("ci-runner"),
  );
  assertEquals(await read("bakery-worker-bwrap.path"), workerBwrapWatch());
});

test("rerunning the script keeps the worker's registration", () => {
  const script = linuxLinkScript(BINDING, SOURCE, NODE);
  assert(!script.includes("registration.json"));
});

test("a path with a quote stays one shell word", () => {
  const script = linuxLinkScript(BINDING, "/home/o'neil/root", NODE);
  assert(script.includes("'/home/o'\\''neil/root'/releases"));
});

test("a link names no coding agent, with or without an agent in its capabilities", () => {
  for (const capabilities of [["git"], ["git", "claude"], ["git", "codex"]]) {
    const spec = linkServiceSpec(
      { ...BINDING, capabilities },
      LINK_LINUX_ROOT,
      "bakery-worker",
      NODE,
    );
    assertEquals(spec.settings.BAKERY_NODE, NODE);
    assertEquals(
      Object.keys(spec.settings).filter((name) => name.includes("HARNESS")),
      [],
    );
    assertEquals(
      spec.settings.BAKERY_WORKER_AGENT_WORKSPACE,
      "/var/lib/bakery-worker/workspace",
    );
  }
});

test("a link from a server build sends the pin guard and explains a missing pin", async () => {
  const host = {
    target: "linux" as const,
    root: SOURCE,
    home: "/home/ana",
    uid: 1000,
    username: "ana",
    node: NODE,
    serverBuild: true,
  };
  const refused = fakeRunner([BUILD_TRUST_MISSING_EXIT]);
  const error = await assertRejects(
    () => startLinkedService(BINDING, host, refused.runner),
    LinkStepFailed,
  );
  assert(
    refused.runs[0]![3]!.includes(`|| exit ${BUILD_TRUST_MISSING_EXIT}`),
  );
  assert(error.message.includes("signing key was not saved"), error.message);
  assert(error.message.includes("The service was left as it was."));
  const plain = fakeRunner();
  await startLinkedService(
    BINDING,
    { ...host, serverBuild: false },
    plain.runner,
  );
  assert(!plain.runs[0]![3]!.includes(`|| exit ${BUILD_TRUST_MISSING_EXIT}`));
});

test("on Linux, link runs the script once under sudo and stops on a failure", async () => {
  const ok = fakeRunner();
  await startLinkedService(BINDING, {
    target: "linux",
    root: SOURCE,
    home: "/home/ana",
    uid: 1000,
    username: "ana",
    node: NODE,
  }, ok.runner);
  assertEquals(ok.runs.length, 1);
  assertEquals(ok.runs[0]!.slice(0, 3), ["sudo", "sh", "-c"]);
  const failed = fakeRunner([1]);
  const error = await assertRejects(
    () =>
      startLinkedService(BINDING, {
        target: "linux",
        root: SOURCE,
        home: "/home/ana",
        uid: 1000,
        username: "ana",
        node: NODE,
      }, failed.runner),
    LinkStepFailed,
  );
  assertEquals(error.log, `${SOURCE}/service.log`);
});

test("on macOS, link writes the LaunchAgent and loads it in the user's session", async () => {
  const mac = { ...BINDING, os: "macos" as const };
  const fake = fakeRunner([1, 0]);
  await startLinkedService(mac, {
    target: "macos",
    root: "/Users/ana/.local/share/bakery-worker",
    home: "/Users/ana",
    uid: 501,
    username: "ana",
    node: NODE,
  }, fake.runner);
  const expected = macLinkService(
    mac,
    "/Users/ana/.local/share/bakery-worker",
    "ana",
    "/Users/ana",
    501,
    NODE,
  );
  assertEquals(fake.directories, ["/Users/ana/Library/LaunchAgents"]);
  assertEquals(fake.files, [{
    path: "/Users/ana/Library/LaunchAgents/io.bakery.worker.plist",
    text: expected.plist,
    mode: 0o644,
  }]);
  assertEquals(fake.runs, [
    ["launchctl", "bootout", "gui/501/io.bakery.worker"],
    [
      "launchctl",
      "bootstrap",
      "gui/501",
      "/Users/ana/Library/LaunchAgents/io.bakery.worker.plist",
    ],
  ]);
  assert(!fake.runs.some((argv) => argv[0] === "sudo"));
  const refused = fakeRunner([0, 5]);
  await assertRejects(
    () =>
      startLinkedService(mac, {
        target: "macos",
        root: "/Users/ana/.local/share/bakery-worker",
        home: "/Users/ana",
        uid: 501,
        username: "ana",
        node: NODE,
      }, refused.runner),
    LinkStepFailed,
  );
});

test("a Linux repair for another machine stops with its own words", async () => {
  const fake = fakeRunner([3]);
  const error = await assertRejects(
    () =>
      startLinkedService(
        BINDING,
        {
          target: "linux",
          root: SOURCE,
          home: "/home/ana",
          uid: 1000,
          username: "ana",
          node: NODE,
        },
        fake.runner,
        "0b2d6f43-5c1e-4f8e-8d2a-7e9a1c4b2f02",
      ),
    LinkStepFailed,
  );
  assert(error.message.includes("another machine"));
});

const MAC_ROOT = "/Users/ana/.local/share/bakery-worker";
const MAC_REGISTRATION = `${MAC_ROOT}/state/registration.json`;
const MAC_SET_ASIDE = `${MAC_ROOT}/state/registration.before-repair.json`;
const MAC_HOST = {
  target: "macos" as const,
  root: MAC_ROOT,
  home: "/Users/ana",
  uid: 501,
  username: "ana",
  node: NODE,
};
const REPAIRED = "6c1f0c1e-4b0e-4c55-9a59-3c3e8f6b1a01";

test("a macOS repair sets the old registration aside and keeps it after the agent starts", async () => {
  const fake = fakeRunner([0, 0], [MAC_REGISTRATION]);
  await startLinkedService(
    { ...BINDING, os: "macos" },
    MAC_HOST,
    fake.runner,
    REPAIRED,
  );
  assertEquals(fake.moved, [[MAC_REGISTRATION, MAC_SET_ASIDE]]);
  assertEquals(fake.removed, []);
  assertEquals(
    [...fake.present],
    [MAC_SET_ASIDE],
    "a worker that never connects can still be repaired",
  );
});

test("a failed macOS repair puts the old registration back, so the same command can be run again", async () => {
  const fake = fakeRunner([0, 5], [MAC_REGISTRATION]);
  await assertRejects(
    () =>
      startLinkedService(
        { ...BINDING, os: "macos" },
        MAC_HOST,
        fake.runner,
        REPAIRED,
      ),
    LinkStepFailed,
  );
  assertEquals([...fake.present], [MAC_REGISTRATION]);
  assertEquals(fake.removed, []);
});

test("a Linux repair keeps the old registration set aside after the service restarts", () => {
  const lines = linuxLinkScript(BINDING, SOURCE, NODE, REPAIRED).split("\n");
  const registration = "'/var/lib/bakery-worker/state/registration.json'";
  const setAside =
    "'/var/lib/bakery-worker/state/registration.before-repair.json'";
  assert(lines[1]!.includes(`${registration} || grep -Eqs`));
  assert(lines[1]!.includes(`${setAside} || exit 3`));
  const moveAside = lines.findIndex((line) =>
    line ===
      `if [ -e ${registration} ]; then mv -f ${registration} ${setAside}; fi`
  );
  const restoreOnFail = lines.findIndex((line) => line.startsWith("trap '"));
  const restart = lines.indexOf("systemctl restart bakery-worker");
  assert(moveAside > 0 && restoreOnFail === moveAside + 1);
  assert(restart > restoreOnFail);
  assertEquals(lines[restart + 1], "trap - EXIT");
  assert(
    !lines.some((line) => line === `rm -f ${setAside}`),
    "the set-aside stays until a new registration exists",
  );
  assert(!lines.some((line) => line === `rm -f ${registration}`));
  assert(!linuxLinkScript(BINDING, SOURCE, NODE).includes("registration"));
});

test("Linux link says plainly when the service account cannot run this Node.js", async () => {
  const fake = fakeRunner([69]);
  const error = await assertRejects(
    () =>
      startLinkedService(BINDING, {
        target: "linux",
        root: SOURCE,
        home: "/home/ana",
        uid: 1000,
        username: "ana",
        node: "/home/ana/.nvm/versions/node/v24.0.0/bin/node",
      }, fake.runner),
    LinkStepFailed,
  );
  assert(
    error.message.includes(
      "The bakery-worker account cannot run Node.js at /home/ana/.nvm/versions/node/v24.0.0/bin/node.",
    ),
    error.message,
  );
});

test("Linux link names each missing requirement and says the service is unchanged", async () => {
  for (
    const [code, said] of [
      [SYSTEMD_TOO_OLD_EXIT, "does not run systemd 254 or newer"],
      [BWRAP_MISSING_EXIT, "Install the bubblewrap package"],
      [NAMESPACES_REFUSED_EXIT, "cannot create user namespaces"],
    ] as const
  ) {
    const error = await assertRejects(
      () =>
        startLinkedService(BINDING, {
          target: "linux",
          root: SOURCE,
          home: "/home/ana",
          uid: 1000,
          username: "ana",
          node: NODE,
        }, fakeRunner([code]).runner),
      LinkStepFailed,
    );
    assert(error.message.includes(said), error.message);
    assert(
      error.message.includes("The service was left as it was."),
      error.message,
    );
  }
});

test("Linux link names the program a run needs that the machine lacks", async () => {
  assert(NATIVE_RUNTIME_REQUIRED_EXECUTABLES.includes(GIT_EXECUTABLE));
  const script = linuxLinkScript(BINDING, SOURCE, NODE);
  for (const [at, path] of NATIVE_RUNTIME_REQUIRED_EXECUTABLES.entries()) {
    const code = MISSING_TOOL_EXIT_BASE + at;
    assert(
      script.includes(
        `runuser -u bakery-worker -- test -x ${path} || exit ${code}`,
      ),
      path,
    );
    const error = await assertRejects(
      () =>
        startLinkedService(BINDING, {
          target: "linux",
          root: SOURCE,
          home: "/home/ana",
          uid: 1000,
          username: "ana",
          node: NODE,
        }, fakeRunner([code]).runner),
      LinkStepFailed,
    );
    assert(error.message.startsWith(`${path} is missing`), error.message);
    assert(
      error.message.includes(
        path === "/usr/bin/node"
          ? "Install Node.js 24 or newer system-wide"
          : "Install the",
      ),
      error.message,
    );
  }
  assert(
    script.indexOf("test -x /usr/bin/true") < script.indexOf("setpriv"),
    "a missing program is named before the sandbox trials that use it",
  );
});

test("a service step whose program cannot start leaves the reason in the log it names", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-service-"));
  try {
    const log = join(dir, "service.log");
    const missing = join(dir, "sudo");
    assertEquals(await systemServiceRunner.run([missing], log), 127);
    assert((await readFile(log, "utf8")).includes(missing));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
