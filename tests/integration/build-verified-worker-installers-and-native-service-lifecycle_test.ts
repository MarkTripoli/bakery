import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import {
  type ReleaseConfig,
  spawnProgram,
  systemProbes,
} from "../../packages/worker-bootstrap/src/index.ts";
import { execFile } from "node:child_process";
import {
  APPARMOR_REFUSED_EXIT,
  BWRAP_MISSING_EXIT,
  linuxLinkScript,
  MISSING_TOOL_EXIT_BASE,
  NAMESPACES_REFUSED_EXIT,
  NODE_UNUSABLE_EXIT,
  SYSTEMD_TOO_OLD_EXIT,
} from "../../packages/worker-bootstrap/src/service-link.ts";
import type { PairingBinding } from "../../packages/worker-bootstrap/src/pairing.ts";
import { NATIVE_RUNTIME_REQUIRED_EXECUTABLES } from "../../packages/contracts/src/native-runtime-tools.ts";
import {
  USERNS_RESTRICTION,
  WORKER_BWRAP_DIRECTORY,
  ROOT_SETUP_PATH,
  WORKER_BWRAP_PROFILE,
  WORKER_BWRAP_PROFILE_STAGING,
  WORKER_BWRAP_REMOVE,
  WORKER_BWRAP_SERVICE,
  WORKER_BWRAP_WATCH,
  workerBwrapRemoveScript,
} from "../../packages/worker-bootstrap/src/service-bwrap.ts";

// #18 (B08.06), local fixtures (G2): the verified installer end to end against
// real loopback HTTP servers, a real file system and the real command-line
// entry. A release origin serves signed manifests and files; a fake Bakery
// serves the enrollment inspection. What a real Linux runner proves for
// service stop/restart/sleep (AC3, G3) is owned by B15.06, not here.

const SECRET = "bk_setup_8f3a1c5e9d7b2a4f";
const DAY = 24 * 60 * 60 * 1000;
const SCRIPT_1 = new TextEncoder().encode(
  "#!/bin/sh\necho bakery worker 1.2.3\n",
);
const SCRIPT_2 = new TextEncoder().encode(
  "#!/bin/sh\necho bakery worker 2.0.0\n",
);
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function testKey(keyId: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "der", type: "spki" }))
    .subarray(-32);
  return {
    keyId,
    privateKey,
    trust: { keyId, publicKey: raw.toString("base64") },
  };
}
const KEY = testKey("release-2026-a");
const STRANGER = testKey("release-2026-z");

function signed(
  release: string,
  binary: Uint8Array,
  key = KEY,
  over: Record<string, unknown> = {},
): string {
  const payload = Buffer.from(
    JSON.stringify({
      schema: 1,
      release,
      issuedAt: new Date(Date.now() - DAY).toISOString(),
      expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
      protocol: { min: 3, max: 4 },
      stateFormat: 2,
      targets: {
        "linux-x64": {
          file: `bakery-worker-${release}-linux-x64`,
          size: binary.byteLength,
          sha256: sha(binary),
        },
      },
      ...over,
    }),
    "utf8",
  );
  return JSON.stringify({
    keyId: key.keyId,
    payload: payload.toString("base64"),
    signature: sign(null, payload, key.privateKey).toString("base64"),
  });
}

type Handler = (request: Request) => Response | Promise<Response>;

function serve(handler: Handler) {
  const requests: string[] = [];
  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    onListen: () => undefined,
  }, (request) => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`);
    return handler(request);
  });
  return {
    origin: `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`,
    requests,
    close: () => server.shutdown(),
  };
}

/** A release origin that serves releases 1.2.3 and 2.0.0 (bad ones are made by overriding). */
function releaseOrigin(over: Record<string, Handler> = {}) {
  const routes: Record<string, Handler> = {
    "/releases/1.2.3/manifest.json": () =>
      new Response(signed("1.2.3", SCRIPT_1)),
    "/releases/1.2.3/bakery-worker-1.2.3-linux-x64": () =>
      new Response(SCRIPT_1),
    "/releases/2.0.0/manifest.json": () =>
      new Response(signed("2.0.0", SCRIPT_2)),
    "/releases/2.0.0/bakery-worker-2.0.0-linux-x64": () =>
      new Response(SCRIPT_2),
    ...over,
  };
  return serve((request) => {
    const route = routes[new URL(request.url).pathname];
    return route ? route(request) : new Response("not found", { status: 404 });
  });
}

const PREVIEW = {
  enrollmentId: "00000000-0000-4000-8000-0000000000e1",
  organizationName: "Acme",
  name: "build-linux-01",
  os: "linux",
  architecture: "x64",
  slots: 2,
  capabilities: ["git", "shell", "claude"],
  expiresAt: "2026-11-14T00:10:00.000Z",
  state: "pending",
};

/** A fake Bakery: it only inspects. Anything else asked of it is a request to create a host. */
function bakery(preview: unknown = PREVIEW) {
  return serve((request) => {
    if (
      request.method === "POST" &&
      new URL(request.url).pathname === "/v1/worker/enrollment-inspection"
    ) {
      return Response.json(preview);
    }
    return new Response("unexpected", { status: 500 });
  });
}

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bakery-install-it-"));
  await chmod(root, 0o700);
  return root;
}

async function codeFile(root: string): Promise<string> {
  const path = `${root}.code`;
  await writeFile(path, `${SECRET}\n`, { mode: 0o600 });
  return path;
}

async function treeOf(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const info = await lstat(path);
        out.push(
          `${path}:${info.size}:${info.mode}:${
            entry.isSymbolicLink() ? await readlink(path) : ""
          }`,
        );
      }
    }
  };
  await walk(root);
  return out.sort();
}

const ENTRY =
  new URL("../fixtures/worker-bootstrap-test-entry.ts", import.meta.url)
    .pathname;

/**
 * The real command line as its own process, with this test's release origin and
 * local test keys. (An install activates with a symlink, which this lane's
 * scoped permissions do not allow in-process; a real process is also what an
 * operator runs.) The confirmation is answered on stdin.
 */
async function cli(
  root: string,
  releases: string,
  args: string[],
  options: { answer?: string; env?: Record<string, string> } = {},
) {
  const config: ReleaseConfig = {
    origin: releases,
    trustRoot: [KEY.trust],
    protocol: 3,
    stateFormat: 2,
  };
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "--allow-all", ENTRY, ...args, "--root", root],
    env: {
      HOME: join(root, ".."),
      BAKERY_TEST_RELEASE_CONFIG: JSON.stringify(config),
      ...options.env,
    },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(`${options.answer ?? "y"}\n`));
  await writer.close();
  const output = await child.output();
  return {
    code: output.code,
    text: new TextDecoder().decode(output.stdout) +
      new TextDecoder().decode(output.stderr),
  };
}

const setup = (
  bakeryOrigin: string,
  file: string,
  release = "1.2.3",
  extra: string[] = [],
) => [
  "setup",
  "--server",
  bakeryOrigin,
  "--release",
  release,
  "--token-file",
  file,
  ...extra,
];

Deno.test("a fresh host installs the signed release over HTTP, runs it, and pairs, with the code only in its protected file", async () => {
  const root = await tempRoot();
  const releases = releaseOrigin();
  const server = bakery();
  try {
    const file = await codeFile(root);
    const result = await cli(root, releases.origin, setup(server.origin, file));
    assertEquals(result.code, 0, result.text);
    assertStringIncludes(result.text, "Installed release 1.2.3 for linux-x64.");
    assertStringIncludes(result.text, "Organization: Acme");
    assertStringIncludes(result.text, "Paired.");
    assertEquals(releases.requests, [
      "GET /releases/1.2.3/manifest.json",
      "GET /releases/1.2.3/bakery-worker-1.2.3-linux-x64",
    ]);
    assertEquals(server.requests, ["POST /v1/worker/enrollment-inspection"]);
    // What was installed is exactly the signed file, and it runs.
    const binary = join(root, "current", "bakery-worker");
    assertEquals(await readFile(binary), Buffer.from(SCRIPT_1));
    const run = await spawnProgram([binary]);
    assertEquals(run.code, 0);
    assertEquals(run.stdout.trim(), "bakery worker 1.2.3");
    assertEquals(
      (await lstat(join(root, "enrollment-token"))).mode & 0o777,
      0o600,
    );
    assertEquals(
      await readFile(join(root, "enrollment-token"), "utf8"),
      `${SECRET}\n`,
    );
    assertFalse(result.text.includes(SECRET));
  } finally {
    await releases.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
    await rm(`${root}.code`, { force: true });
  }
});

Deno.test(
  "AC1: an interrupted download, a bad signature, an unsupported target or a refused permission leaves the prior working install intact",
  {
    // A connection destroyed mid-body leaves the socket's close to the runtime.
    sanitizeOps: false,
    sanitizeResources: false,
  },
  async () => {
    const root = await tempRoot();
    const good = releaseOrigin();
    const server = bakery();
    try {
      const file = await codeFile(root);
      assertEquals(
        (await cli(root, good.origin, setup(server.origin, file))).code,
        0,
      );
      const before = await treeOf(root);

      const broken: [string, Record<string, Handler>, string][] = [
        ["a connection cut mid-file", {
          "/releases/2.0.0/bakery-worker-2.0.0-linux-x64": () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(SCRIPT_2.subarray(0, 8));
                  controller.error(new Error("connection reset"));
                },
              }),
              { headers: { "content-length": String(SCRIPT_2.byteLength) } },
            ),
        }, "download was interrupted"],
        ["a stranger's signature", {
          "/releases/2.0.0/manifest.json": () =>
            new Response(signed("2.0.0", SCRIPT_2, STRANGER)),
        }, "key this bootstrap does not trust"],
        ["a file that is not the signed one", {
          "/releases/2.0.0/bakery-worker-2.0.0-linux-x64": () =>
            new Response(new Uint8Array(SCRIPT_2.byteLength).fill(65)),
        }, "does not match the signed digest"],
        ["a manifest with no build for this machine", {
          "/releases/2.0.0/manifest.json": () =>
            new Response(
              signed("2.0.0", SCRIPT_2, KEY, {
                targets: {
                  "darwin-arm64": {
                    file: "x",
                    size: 1,
                    sha256: "0".repeat(64),
                  },
                },
              }),
            ),
        }, "no build for this operating system"],
      ];
      for (const [label, over, fragment] of broken) {
        const origin = releaseOrigin(over);
        try {
          const result = await cli(
            root,
            origin.origin,
            setup(server.origin, file, "2.0.0", ["--upgrade"]),
          );
          assertEquals(result.code, 2, `${label}: ${result.text}`);
          assertStringIncludes(result.text, fragment, label);
        } finally {
          await origin.close();
        }
        assertEquals(
          await treeOf(root),
          before,
          `${label}: the root is as it was`,
        );
        const run = await spawnProgram([
          join(root, "current", "bakery-worker"),
        ]);
        assertEquals(
          run.stdout.trim(),
          "bakery worker 1.2.3",
          `${label}: the old worker still runs`,
        );
      }

      // A refused permission: the root became writable by others.
      await chmod(root, 0o777);
      const refused = await cli(
        root,
        good.origin,
        setup(server.origin, file, "2.0.0", ["--upgrade"]),
      );
      assertEquals(refused.code, 2, refused.text);
      await chmod(root, 0o700);
      assertEquals(await treeOf(root), before);
    } finally {
      await chmod(root, 0o700).catch(() => undefined);
      await good.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
      await rm(`${root}.code`, { force: true });
    }
  },
);

Deno.test("AC2: a rerun, a second setup or a second organization in the same root creates no host and moves no ownership", async () => {
  const root = await tempRoot();
  const releases = releaseOrigin();
  const server = bakery();
  const otherOrganization = bakery({
    ...PREVIEW,
    organizationName: "Other Corp",
  });
  const otherSetup = bakery({
    ...PREVIEW,
    enrollmentId: "00000000-0000-4000-8000-0000000000e2",
  });
  try {
    const file = await codeFile(root);
    assertEquals(
      (await cli(root, releases.origin, setup(server.origin, file))).code,
      0,
    );
    const before = await treeOf(root);
    const again = await cli(root, releases.origin, setup(server.origin, file));
    assertEquals(again.code, 0, again.text);
    assertStringIncludes(again.text, "already installed");
    assertStringIncludes(again.text, "already paired with this setup");
    assertEquals(
      (await cli(root, releases.origin, setup(otherOrganization.origin, file)))
        .code,
      2,
    );
    assertEquals(
      (await cli(root, releases.origin, setup(otherSetup.origin, file))).code,
      2,
    );
    assertEquals(await treeOf(root), before);
    // Every request any Bakery saw was an inspection: not one could have created a host.
    for (const seen of [server, otherOrganization, otherSetup]) {
      for (const request of seen.requests) {
        assertEquals(request, "POST /v1/worker/enrollment-inspection");
      }
    }
  } finally {
    await releases.close();
    await server.close();
    await otherOrganization.close();
    await otherSetup.close();
    await rm(root, { recursive: true, force: true });
    await rm(`${root}.code`, { force: true });
  }
});

const BIN =
  new URL("../../packages/worker-bootstrap/src/bin.ts", import.meta.url)
    .pathname;

async function bin(root: string, args: string[]) {
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["run", "--allow-all", BIN, ...args],
    env: { HOME: join(root, "..") },
    stdout: "piped",
    stderr: "piped",
  }).output();
  return {
    code: result.code,
    out: new TextDecoder().decode(result.stdout),
    err: new TextDecoder().decode(result.stderr),
  };
}

Deno.test("the shipped command line runs status, doctor, drain and plan with the real probes, and setup with a release asks the shipped GitHub origin and changes nothing", async () => {
  const root = await tempRoot();
  const releases = releaseOrigin();
  const server = bakery();
  try {
    const file = await codeFile(root);
    assertEquals(
      (await cli(root, releases.origin, setup(server.origin, file))).code,
      0,
    );
    const before = await treeOf(root);

    const status = await bin(root, ["status", "--root", root]);
    assertEquals(status.code, 0, status.err);
    assertStringIncludes(status.out, "Installed: release 1.2.3 for linux-x64");
    assertStringIncludes(status.out, "Paired: Acme");
    assertStringIncludes(status.out, "Service: ");

    const doctor = await bin(root, ["doctor", "--root", root]);
    assert([0, 1, 2].includes(doctor.code), doctor.err);
    for (
      const id of [
        "unprivileged",
        "root",
        "install",
        "pairing",
        "code-file",
        "settings-file",
        "disk",
        "sandbox",
        "service",
      ]
    ) {
      assertStringIncludes(doctor.out, `${id}:`);
    }
    assertStringIncludes(
      doctor.out,
      "ok        install: The installed worker matches its signed digest.",
    );
    assertStringIncludes(
      doctor.out,
      "ok        pairing: Paired with an organization.",
    );
    assertStringIncludes(
      doctor.out,
      "ok        disk: There is enough free disk space.",
    );

    const drain = await bin(root, ["drain", "--root", root]);
    assertEquals(drain.code, 0, drain.err);
    assertStringIncludes(drain.out, "systemctl stop bakery-worker");

    const plan = await bin(root, ["plan", "--root", root]);
    assertEquals(plan.code, 0, plan.err);
    assertStringIncludes(plan.out, "BAKERY_WORKER_NAME=build-linux-01");
    assertStringIncludes(
      plan.out,
      "BAKERY_WORKER_CAPABILITIES=git,shell,claude",
    );
    assertFalse(plan.out.includes(SECRET));

    const shippedOrigin = await bin(root, [
      "setup",
      "--server",
      server.origin,
      "--release",
      "1.2.3",
      "--token-file",
      file,
      "--root",
      root,
    ]);
    assertEquals(shippedOrigin.code, 2);
    assertStringIncludes(
      shippedOrigin.out + shippedOrigin.err,
      "The existing installation was not changed.",
    );
    assertFalse(
      (shippedOrigin.out + shippedOrigin.err).includes("no release origin"),
    );

    const shortcut = await bin(root, [
      "pair",
      "--server",
      server.origin,
      "--token",
      SECRET,
      "--root",
      root,
    ]);
    assertEquals(shortcut.code, 2);
    assertFalse((shortcut.out + shortcut.err).includes(SECRET));

    // None of that changed the root, and the Bakery saw one inspection only.
    assertEquals(await treeOf(root), before);
    assertEquals(server.requests, ["POST /v1/worker/enrollment-inspection"]);
  } finally {
    await releases.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
    await rm(`${root}.code`, { force: true });
  }
});

Deno.test("the real probes answer about the real machine: free space, a user id, the service manager and an unknown program", async () => {
  const probes = systemProbes("linux");
  const free = await probes.freeBytes(tmpdir());
  assert(free !== null && free > 0);
  assertEquals(typeof probes.uid(), "number");
  assert(
    ["active", "inactive", "failed", "absent", "unknown"].includes(
      await probes.serviceState(),
    ),
  );
  assertEquals(await probes.runs(["/nonexistent/program"]), false);
  assertEquals(await probes.runs(["/bin/true"]), true);
});

const PREFLIGHT_BINDING: PairingBinding = {
  version: 1,
  serverOrigin: "https://bakery.example",
  organizationName: "Fixture Org",
  name: "build-box-01",
  os: "linux",
  architecture: "x64",
  slots: 1,
  capabilities: ["git"],
  boundAt: "2026-11-28T00:00:00.000Z",
  enrollmentId: "link",
};

type Machine = Readonly<{
  systemd?: string;
  bwrap?: "missing" | "refused";
  unshare?: "refused";
  node?: "refused";
  without?: string;
  restricted?: boolean;
  ownBwrap?: "refused";
  apparmorParser?: "refused";
  priorSetup?: boolean;
  calls?: string[];
}>;

async function preflight(machine: Machine = {}): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-preflight-"));
  try {
    const commands: Record<string, string> = {
      systemctl: `printf 'systemd %s (fixture)\\n' '${
        machine.systemd ?? "255"
      }'`,
      id: "exit 0",
      runuser: 'shift 3\nexec "$@"',
      setpriv: '[ "$1" = --no-new-privs ] || exit 99\nshift\nexec "$@"',
      node: `exit ${machine.node === "refused" ? 126 : 0}`,
      unshare: `exit ${machine.unshare === "refused" ? 1 : 0}`,
      ...(machine.bwrap === "missing"
        ? {}
        : { bwrap: `exit ${machine.bwrap === "refused" ? 1 : 0}` }),
    };
    const log = join(dir, "calls");
    await writeFile(log, "");
    Object.assign(commands, {
      mv: `echo "mv $*" >>${log}`,
      "remove-bwrap-stub": `echo remove-ran >>${log}`,
      install:
        'for last; do :; done\ncase "$*" in *" /dev/stdin "*) cat >/dev/null ;; esac\ncase "$last" in */bakery-preflight-*/remove) : >"$last" ;; esac',
      apparmor_parser: `echo "apparmor_parser $*" >>${log}\nexit ${
        machine.apparmorParser === "refused" ? 1 : 0
      }`,
      "own-bwrap": `echo "own-bwrap $*" >>${log}\nexit ${
        machine.ownBwrap === "refused" ? 1 : 0
      }`,
    });
    await writeFile(
      join(dir, "restriction"),
      machine.restricted ? "1\n" : "0\n",
    );
    for (const [name, body] of Object.entries(commands)) {
      await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
      await chmod(join(dir, name), 0o755);
    }
    if (machine.priorSetup) await writeFile(join(dir, "remove"), "");
    const tools = join(dir, "tools");
    await mkdir(tools);
    const stand = (path: string) =>
      join(tools, String(NATIVE_RUNTIME_REQUIRED_EXECUTABLES.indexOf(path)));
    for (const path of NATIVE_RUNTIME_REQUIRED_EXECUTABLES) {
      if (path === machine.without) continue;
      await writeFile(stand(path), "#!/bin/sh\n");
      await chmod(stand(path), 0o755);
    }
    const lines = linuxLinkScript(
      PREFLIGHT_BINDING,
      "/home/ana/worker",
      join(dir, "node"),
    )
      .split("\n");
    const checks = lines
      .slice(
        0,
        lines.findIndex((line) => line.startsWith("install --directory")),
      )
      .join("\n")
      .replace(/test -x (\S+)/g, (_, path) => `test -x ${stand(path)}`)
      .replaceAll("/usr/bin/bwrap", join(dir, "bwrap"))
      .replaceAll("/usr/bin/unshare", join(dir, "unshare"))
      .replaceAll("/usr/lib/bakery-worker/bwrap", join(dir, "own-bwrap"))
      .replaceAll(`sh ${WORKER_BWRAP_REMOVE}`, "remove-bwrap-stub")
      .replaceAll(WORKER_BWRAP_PROFILE_STAGING, join(dir, "staging"))
      .replaceAll(WORKER_BWRAP_PROFILE, join(dir, "profile"))
      .replaceAll(WORKER_BWRAP_REMOVE, join(dir, "remove"))
      .replaceAll(USERNS_RESTRICTION, join(dir, "restriction"));
    const code = await new Promise<number>((resolve) => {
      execFile(
        "sh",
        ["-c", checks],
        { env: { PATH: `${dir}:/usr/bin:/bin` } },
        (error) => resolve(error === null ? 0 : Number(error.code)),
      );
    });
    machine.calls?.push(
      ...(await readFile(log, "utf8")).replaceAll(
        join(dir, "staging"),
        WORKER_BWRAP_PROFILE_STAGING,
      ).replaceAll(join(dir, "profile"), WORKER_BWRAP_PROFILE).split("\n")
        .filter(Boolean),
    );
    return code;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

Deno.test("Linux link stops before the service when the machine cannot run the worker", async () => {
  assertEquals(await preflight(), 0);
  assertEquals(await preflight({ systemd: "254" }), 0);
  assertEquals(await preflight({ systemd: "253" }), SYSTEMD_TOO_OLD_EXIT);
  assertEquals(await preflight({ systemd: "" }), SYSTEMD_TOO_OLD_EXIT);
  assertEquals(await preflight({ bwrap: "missing" }), BWRAP_MISSING_EXIT);
  assertEquals(await preflight({ node: "refused" }), NODE_UNUSABLE_EXIT);
  for (const [at, path] of NATIVE_RUNTIME_REQUIRED_EXECUTABLES.entries()) {
    assertEquals(
      await preflight({ without: path }),
      MISSING_TOOL_EXIT_BASE + at,
      path,
    );
  }
  assertEquals(await preflight({ bwrap: "refused" }), NAMESPACES_REFUSED_EXIT);
  assertEquals(
    await preflight({ unshare: "refused" }),
    NAMESPACES_REFUSED_EXIT,
  );
});

Deno.test("Linux link gives the worker its own Bubblewrap only where user namespaces are restricted", async () => {
  const open: string[] = [];
  assertEquals(await preflight({ calls: open }), 0);
  assertEquals(open, []);
  const restricted: string[] = [];
  assertEquals(await preflight({ restricted: true, calls: restricted }), 0);
  assertEquals(restricted.length, 5);
  assertEquals(
    restricted[0],
    `apparmor_parser -r -K ${WORKER_BWRAP_PROFILE_STAGING}`,
  );
  assertEquals(
    restricted[1],
    `mv -f ${WORKER_BWRAP_PROFILE_STAGING} ${WORKER_BWRAP_PROFILE}`,
  );
  assert(restricted[2]!.startsWith("own-bwrap --unshare-user"));
  assert(restricted[3]!.includes("--dev-bind / / -- /"));
  assert(
    restricted[4]!.includes("--unshare-user --ro-bind / / --proc /proc -- /"),
  );
  assert(restricted[4]!.includes("--map-root-user"));

  const refused: string[] = [];
  assertEquals(
    await preflight({ restricted: true, ownBwrap: "refused", calls: refused }),
    NAMESPACES_REFUSED_EXIT,
  );
  assertEquals(refused.at(-1), "remove-ran");

  const kept: string[] = [];
  assertEquals(
    await preflight({
      restricted: true,
      ownBwrap: "refused",
      priorSetup: true,
      calls: kept,
    }),
    NAMESPACES_REFUSED_EXIT,
  );
  assertFalse(kept.includes("remove-ran"));

  const noParser: string[] = [];
  assertEquals(
    await preflight({
      restricted: true,
      apparmorParser: "refused",
      calls: noParser,
    }),
    APPARMOR_REFUSED_EXIT,
  );
  assertFalse(noParser.some((call) => call.startsWith("mv ")));
});

async function removeWith(failing: boolean): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bakery-bwrap-remove-"));
  try {
    const added = [
      WORKER_BWRAP_PROFILE,
      WORKER_BWRAP_SERVICE,
      WORKER_BWRAP_WATCH,
      `${WORKER_BWRAP_DIRECTORY}/bwrap`,
      `${WORKER_BWRAP_DIRECTORY}/remove-bwrap.sh`,
      ROOT_SETUP_PATH,
    ];
    for (const path of added) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), "");
    }
    for (const name of ["systemctl", "apparmor_parser"]) {
      await writeFile(
        join(root, name),
        `#!/bin/sh\necho "${name} $*" >>${join(root, "calls")}\n${
          failing ? "exit 1" : ""
        }\n`,
      );
      await chmod(join(root, name), 0o755);
    }
    const script = workerBwrapRemoveScript()
      .replaceAll("/etc/", `${root}/etc/`)
      .replaceAll("/usr/lib/", `${root}/usr/lib/`)
      .replaceAll("/var/lib/", `${root}/var/lib/`);
    await new Promise<void>((resolve, reject) => {
      execFile(
        "sh",
        ["-c", script],
        { env: { PATH: `${root}:/usr/bin:/bin` } },
        (error) => error === null ? resolve() : reject(error),
      );
    });
    for (const path of [...added, WORKER_BWRAP_DIRECTORY]) {
      await assertRejects(() => lstat(join(root, path)));
    }
    assertEquals(
      (await readFile(join(root, "calls"), "utf8")).trim().split("\n"),
      [
        "systemctl disable --now bakery-worker-bwrap.path bakery-worker-bwrap.service",
        "systemctl daemon-reload",
        `apparmor_parser -R ${root}${WORKER_BWRAP_PROFILE}`,
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

Deno.test("the removal script takes away everything link added for Bubblewrap", async () => {
  await removeWith(false);
});

Deno.test("the removal script still finishes when the units are gone and the profile is not loaded", async () => {
  await removeWith(true);
});
