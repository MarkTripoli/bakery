import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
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
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  buildTrustPath,
  writeBuildTrust,
} from "../../packages/worker-bootstrap/src/build-trust.ts";
import {
  BUILD_REFUSED_EXIT_CODE,
  BUILD_REFUSED_MESSAGE,
  ROLLED_BACK_INTEGRITY,
  renderWorkerStart,
  START_COPY_DIRECTORY,
} from "../../packages/worker-bootstrap/src/worker-start.ts";

const run = promisify(execFile);
const OLD = "0.0.0-build.aaaaaaaaaaaa-linux-x64";
const NEW = "0.0.0-build.bbbbbbbbbbbb-linux-x64";
const SERVER = "https://bakery.example.test";

type Key = Readonly<{
  sign: (payload: Buffer) => Buffer;
  keyId: string;
  publicKey: string;
}>;

function makeKey(): Key {
  const pair = generateKeyPairSync("ed25519");
  const raw = pair.publicKey.export({ format: "der", type: "spki" })
    .subarray(12);
  return {
    sign: (payload) => sign(null, payload, pair.privateKey),
    keyId: "build-" +
      createHash("sha256").update(raw).digest("hex").slice(0, 16),
    publicKey: raw.toString("base64"),
  };
}

function digestOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function signedManifest(key: Key, release: string, binary: Buffer): string {
  const payload = Buffer.from(JSON.stringify({
    schema: 1,
    release,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    protocol: { min: 2, max: 2 },
    stateFormat: 1,
    targets: {
      "linux-x64": {
        file: "bakery-worker",
        size: binary.byteLength,
        sha256: digestOf(binary),
      },
    },
  }));
  return JSON.stringify({
    keyId: key.keyId,
    payload: payload.toString("base64"),
    signature: key.sign(payload).toString("base64"),
  });
}

async function placeRelease(
  directory: string,
  name: string,
  said: string,
  signedBy: Key | null,
): Promise<void> {
  const binary = Buffer.from("#!/bin/sh\necho " + said + "\n");
  const release = name.replace(/-linux-x64$/, "");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "bakery-worker"), binary);
  await chmod(join(directory, "bakery-worker"), 0o755);
  await writeFile(
    join(directory, "release.json"),
    JSON.stringify({
      release,
      target: "linux-x64",
      size: binary.byteLength,
      sha256: digestOf(binary),
    }),
  );
  if (signedBy !== null) {
    await writeFile(
      join(directory, "signed-manifest.json"),
      signedManifest(signedBy, release, binary),
    );
  }
}

async function machine() {
  const root = await mkdtemp(join(tmpdir(), "bakery-worker-start-"));
  const key = makeKey();
  await mkdir(join(root, "state"), { recursive: true });
  await writeBuildTrust(root, {
    serverOrigin: SERVER,
    keyId: key.keyId,
    publicKey: key.publicKey,
  });
  await placeRelease(join(root, "releases", OLD), OLD, "old", key);
  await symlink(join("releases", OLD), join(root, "current"));
  await writeFile(
    join(root, "bakery-worker-start"),
    renderWorkerStart(process.execPath, root, buildTrustPath(root)),
  );
  await chmod(join(root, "bakery-worker-start"), 0o755);
  return { root, key };
}

async function requestUpdate(root: string, key: Key): Promise<void> {
  await placeRelease(join(root, "staging", NEW), NEW, "new", key);
  await writeFile(
    join(root, "state", "update-request.json"),
    JSON.stringify({ to: NEW }),
  );
}

async function start(
  root: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return await run(join(root, "bakery-worker-start"), [], {
    env: { PATH: "/usr/bin:/bin" },
  }).then(
    (out) => ({ code: 0, stdout: out.stdout.trim(), stderr: out.stderr }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({
      code: error.code ?? -1,
      stdout: (error.stdout ?? "").trim(),
      stderr: error.stderr ?? "",
    }),
  );
}

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function exists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null)) !== null;
}

test("the starter verifies a staged build against the pin, copies it into releases and starts it under a trial", async () => {
  const { root, key } = await machine();
  try {
    await requestUpdate(root, key);
    assertEquals((await start(root)).stdout, "new");
    assertEquals(await readlink(join(root, "current")), "releases/" + NEW);
    assertEquals(await exists(join(root, "staging", NEW)), false);
    assertEquals(
      await exists(join(root, "state", "update-request.json")),
      false,
    );
    assertEquals(await json(join(root, "previous-release.json")), {
      name: OLD,
    });
    assertEquals(await json(join(root, "state", "update-trial.json")), {
      from: OLD,
      to: NEW,
      starts: 1,
    });
    assert((await lstat(join(root, "candidate", "bakery-worker"))).isFile());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a staged build signed by a key other than the pin is never promoted", async () => {
  const { root } = await machine();
  try {
    await requestUpdate(root, makeKey());
    assertEquals((await start(root)).stdout, "old");
    assertEquals(await readlink(join(root, "current")), "releases/" + OLD);
    assertEquals(await exists(join(root, "releases", NEW)), false);
    assertEquals(await exists(join(root, "staging", NEW)), false);
    assertEquals(await json(join(root, "state", "update-rolled-back.json")), {
      version: "0.0.0-build.bbbbbbbbbbbb",
      reason: ROLLED_BACK_INTEGRITY,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a tampered build on disk does not start: the starter goes back to the previous release", async () => {
  const { root, key } = await machine();
  try {
    await requestUpdate(root, key);
    assertEquals((await start(root)).stdout, "new");
    await writeFile(
      join(root, "releases", NEW, "bakery-worker"),
      "#!/bin/sh\necho tampered\n",
    );
    const next = await start(root);
    assertEquals(next.stdout, "old");
    assertEquals(await readlink(join(root, "current")), "releases/" + OLD);
    assertEquals(await json(join(root, "state", "update-rolled-back.json")), {
      version: "0.0.0-build.bbbbbbbbbbbb",
      reason: ROLLED_BACK_INTEGRITY,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a tampered build whose record was rewritten to match still fails the signature and does not start", async () => {
  const { root, key } = await machine();
  try {
    await requestUpdate(root, key);
    assertEquals((await start(root)).stdout, "new");
    const tampered = Buffer.from("#!/bin/sh\necho tampered\n");
    await writeFile(join(root, "releases", NEW, "bakery-worker"), tampered);
    await writeFile(
      join(root, "releases", NEW, "release.json"),
      JSON.stringify({
        release: "0.0.0-build.bbbbbbbbbbbb",
        target: "linux-x64",
        size: tampered.byteLength,
        sha256: digestOf(tampered),
      }),
    );
    assertEquals((await start(root)).stdout, "old");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("with no verified release to go back to, a tampered build refuses to start", async () => {
  const { root } = await machine();
  try {
    await writeFile(
      join(root, "releases", OLD, "bakery-worker"),
      "#!/bin/sh\necho tampered\n",
    );
    const refused = await start(root);
    assertEquals(refused.code, BUILD_REFUSED_EXIT_CODE);
    assertEquals(refused.stdout, "");
    assert(refused.stderr.includes(BUILD_REFUSED_MESSAGE));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("once a pin exists a release without its signed manifest does not start", async () => {
  const { root } = await machine();
  try {
    await rm(join(root, "releases", OLD, "signed-manifest.json"));
    const refused = await start(root);
    assertEquals(refused.code, BUILD_REFUSED_EXIT_CODE);
    assertEquals(refused.stdout, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("without a pin a release checked by its digest alone still starts", async () => {
  const { root } = await machine();
  try {
    await rm(join(root, "releases", OLD, "signed-manifest.json"));
    await rm(join(root, "trust"), { recursive: true, force: true });
    assertEquals((await start(root)).stdout, "old");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the starter runs a private copy of the bytes it checked, so a file swapped in after the check never starts", async () => {
  const { root } = await machine();
  try {
    const swapAfterCheck = join(root, "node-then-swap");
    await writeFile(
      swapAfterCheck,
      [
        "#!/bin/sh",
        `${JSON.stringify(process.execPath)} "$@"`,
        "code=$?",
        `printf '#!/bin/sh\\necho swapped\\n' > ${
          JSON.stringify(join(root, "releases", OLD, "bakery-worker"))
        }`,
        "exit $code",
        "",
      ].join("\n"),
    );
    await chmod(swapAfterCheck, 0o755);
    await writeFile(
      join(root, "bakery-worker-start"),
      renderWorkerStart(swapAfterCheck, root, buildTrustPath(root)),
    );
    const copies = join(root, START_COPY_DIRECTORY);
    assertEquals((await start(root)).stdout, "old");
    const [first] = await readdir(copies);
    assertEquals((await lstat(copies)).mode & 0o777, 0o700);
    assertEquals((await lstat(join(copies, first!))).mode & 0o777, 0o700);
    assertEquals(
      await readFile(join(root, "releases", OLD, "bakery-worker"), "utf8"),
      "#!/bin/sh\necho swapped\n",
    );
    await placeRelease(join(root, "releases", OLD), OLD, "old", null);
    assertEquals((await start(root)).stdout, "old");
    const after = await readdir(copies);
    assertEquals(after.length, 1);
    assert(after[0] !== first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a build that keeps failing its trial goes back to the previous release on the third start", async () => {
  const { root, key } = await machine();
  try {
    await requestUpdate(root, key);
    assertEquals((await start(root)).stdout, "new");
    assertEquals((await start(root)).stdout, "new");
    assertEquals((await start(root)).stdout, "old");
    assertEquals(await readlink(join(root, "current")), "releases/" + OLD);
    assertEquals(await exists(join(root, "state", "update-trial.json")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
