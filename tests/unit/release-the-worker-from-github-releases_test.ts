import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { Buffer } from "node:buffer";
import { LinkStepFailed } from "../../packages/worker-bootstrap/src/link.ts";
import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import {
  BootstrapError,
  boundedDownload,
  installForLink,
  installFromOrigin,
  meetsNodeRequirement,
  newestPublishedRelease,
  type ReleaseConfig,
  verifySignedManifest,
} from "../../packages/worker-bootstrap/src/index.ts";
import { SUPPORTED_TARGETS } from "../../packages/worker-bootstrap/src/manifest.ts";
import {
  publicKeyOf,
  releaseConfigSource,
  releaseKeyId,
  sha256Of,
} from "../../packages/worker-bootstrap/scripts/release-signing.ts";
import { signReleaseManifest } from "../../packages/worker-bootstrap/scripts/sign-release-manifest.ts";
import { writeReleaseConfig } from "../../packages/worker-bootstrap/scripts/write-release-config.ts";
import { WORKER_PROTOCOL_VERSION } from "../../apps/worker/src/client.ts";
import { createWorkerReleaseLookup } from "../../apps/server/src/modules/execution/worker-release.ts";
import { RELEASE_CONFIG as SHIPPED } from "../../packages/worker-bootstrap/src/release-config.ts";

const run = promisify(execFile);
const GITHUB = "https://github.com";
const BASE = "/MarkTripoli/bakery/releases/download/v1.2.3";
const FILE = "bakery-worker-1.2.3-linux-x64";
const BODY = new TextEncoder().encode("#!/bin/sh\necho bakery worker 1.2.3\n");
const NOW = new Date("2026-12-07T00:00:00.000Z");
const ASSET =
  "https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sp=r&sig=x";
const SIGN_SCRIPT = new URL(
  "../../packages/worker-bootstrap/scripts/sign-release-manifest.ts",
  import.meta.url,
).pathname;

function testSigningKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, pem, publicKey: publicKeyOf(privateKey) };
}

function network(answer: (url: string, index: number) => Response) {
  const urls: string[] = [];
  return {
    urls,
    fetch: ((url: string) => {
      urls.push(String(url));
      return Promise.resolve(answer(String(url), urls.length - 1));
    }) as unknown as typeof fetch,
  };
}

const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } });

async function drain(iterable: AsyncIterable<Uint8Array>): Promise<number> {
  let total = 0;
  for await (const chunk of iterable) total += chunk.byteLength;
  return total;
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    assert(error instanceof BootstrapError, `a BootstrapError, got ${error}`);
    return error.code;
  }
  return "no error";
}

const LIST =
  "https://api.github.com/repos/MarkTripoli/bakery/releases?per_page=100&page=1";
const ORIGIN = {
  kind: "github-releases",
  repository: "MarkTripoli/bakery",
} as const;

const listing = (
  release: string,
  over: Readonly<Record<string, unknown>> = {},
) => ({
  tag_name: `v${release}`,
  draft: false,
  prerelease: release.includes("-"),
  assets: [{ name: "manifest.json" }],
  ...over,
});

const newestOf = (releases: readonly unknown[]) =>
  newestPublishedRelease(
    ORIGIN,
    network(() => Response.json(releases)).fetch,
  );

const download = (
  fake: { fetch: typeof fetch },
  path = `${BASE}/${FILE}`,
  origin = GITHUB,
) =>
  drain(
    boundedDownload({
      origin,
      path,
      expectedBytes: BODY.byteLength,
      fetch: fake.fetch,
    })(),
  );

test("a GitHub release download follows the redirect to the release asset host and keeps its signed query", async () => {
  for (
    const host of [
      "release-assets.githubusercontent.com",
      "objects.githubusercontent.com",
    ]
  ) {
    const asset =
      `https://${host}/github-production-release-asset/1/abc?sp=r&sig=x`;
    const fake = network((_, index) =>
      index === 0 ? redirect(asset) : new Response(BODY)
    );
    assertEquals(await download(fake), BODY.byteLength);
    assertEquals(fake.urls, [`${GITHUB}${BASE}/${FILE}`, asset]);
  }
});

test("a GitHub release path outside /releases/download/ is refused before any request", async () => {
  for (
    const path of [
      `/MarkTripoli/bakery/archive/v1.2.3/${FILE}`,
      `/MarkTripoli/bakery/releases/latest/${FILE}`,
      `/MarkTripoli/bakery/releases/download/1.2.3/${FILE}`,
      `/MarkTripoli/releases/download/v1.2.3/${FILE}`,
      `/MarkTripoli/bakery/releases/download/v1.2.3/sub/${FILE}`,
    ]
  ) {
    const fake = network(() => new Response(BODY));
    assertEquals(
      await refusal(() => download(fake, path)),
      "DOWNLOAD_PATH_INVALID",
      path,
    );
    assertEquals(fake.urls, []);
  }
});

test("a GitHub release redirect to any other host, scheme, port or path is refused", async () => {
  for (
    const location of [
      "https://evil.example/github-production-release-asset/1/abc",
      "http://release-assets.githubusercontent.com/github-production-release-asset/1/abc",
      "https://release-assets.githubusercontent.com:8443/github-production-release-asset/1/abc",
      "https://user:pass@objects.githubusercontent.com/a",
      "https://githubusercontent.com/a",
      "https://raw.githubusercontent.com/MarkTripoli/bakery/main/x",
      "https://objects.githubusercontent.com/a#frag",
      `https://objects.githubusercontent.com/a?${"x".repeat(5000)}`,
      "/MarkTripoli/bakery/archive/x",
    ]
  ) {
    const fake = network((_, index) =>
      index === 0 ? redirect(location) : new Response(BODY)
    );
    assertEquals(
      await refusal(() => download(fake)),
      "DOWNLOAD_REDIRECT_REFUSED",
      location,
    );
    assertEquals(fake.urls.length, 1);
  }
});

test("asset hosts are only redirect targets of the GitHub origin, never an origin of their own", async () => {
  const fake = network((_, index) =>
    index === 0 ? redirect(ASSET) : new Response(BODY)
  );
  assertEquals(
    await refusal(() =>
      download(fake, "/releases/1.2.3/x", "https://releases.bakery.example")
    ),
    "DOWNLOAD_REDIRECT_REFUSED",
  );
  assertEquals(
    await refusal(() =>
      download(network(() => new Response(BODY)), "/a", "http://github.com")
    ),
    "DOWNLOAD_ORIGIN_INVALID",
  );
});

test("the signing script's manifest installs from the GitHub releases layout under a baked config", async () => {
  const key = testSigningKey();
  const dir = await mkdtemp(join(tmpdir(), "bakery-release-"));
  const root = await mkdtemp(join(tmpdir(), "bakery-release-root-"));
  try {
    const artifact = join(dir, FILE);
    await writeFile(artifact, BODY);
    const out = join(dir, "manifest.json");
    await signReleaseManifest(
      [
        "--release",
        "1.2.3",
        "--target",
        "linux-x64",
        "--artifact",
        artifact,
        "--protocol-min",
        "2",
        "--protocol-max",
        "2",
        "--state-format",
        "1",
        "--valid-days",
        "90",
        "--out",
        out,
      ],
      {
        RELEASE_MANIFEST_SIGNING_KEY: key.pem,
        RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey,
      },
      NOW,
      [key.publicKey],
    );
    const manifest = await readFile(out, "utf8");
    const configPath = join(dir, "release-config.ts");
    await writeReleaseConfig(
      [
        "--release",
        "1.2.3",
        "--repository",
        "MarkTripoli/bakery",
        "--protocol",
        "2",
        "--state-format",
        "1",
      ],
      { RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey },
      configPath,
    );
    const { RELEASE_CONFIG } = await import(configPath) as {
      RELEASE_CONFIG: ReleaseConfig;
    };
    assertEquals(RELEASE_CONFIG, {
      release: "1.2.3",
      origin: { kind: "github-releases", repository: "MarkTripoli/bakery" },
      trustRoot: [{
        keyId: releaseKeyId(key.publicKey),
        publicKey: key.publicKey,
      }],
      protocol: 2,
      stateFormat: 1,
    });
    const verified = verifySignedManifest(manifest, {
      trustRoot: RELEASE_CONFIG.trustRoot,
      release: "1.2.3",
      target: "linux-x64",
      now: NOW,
      protocol: 2,
      stateFormat: 1,
    });
    assertEquals(verified.sha256, sha256Of(BODY));
    assertEquals(verified.size, BODY.byteLength);
    assertEquals(verified.file, FILE);
    assertEquals(verified.expiresAt, "2027-03-07T00:00:00.000Z");

    const fake = network((url) => {
      if (url === `${GITHUB}${BASE}/manifest.json`) {
        return redirect(`${ASSET}&f=m`);
      }
      if (url === `${GITHUB}${BASE}/${FILE}`) return redirect(`${ASSET}&f=b`);
      if (url.endsWith("&f=m")) return new Response(manifest);
      if (url.endsWith("&f=b")) return new Response(BODY);
      return new Response("not found", { status: 404 });
    });
    const result = await installFromOrigin({
      root,
      release: "1.2.3",
      config: RELEASE_CONFIG,
      fetch: fake.fetch,
      now: NOW,
      platform: "linux",
      arch: "x64",
    });
    assertEquals(result.status, "installed");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("the key id is derived from the public key alone and a config can trust two keys during rotation", () => {
  const first = testSigningKey();
  const second = testSigningKey();
  assertEquals(releaseKeyId(first.publicKey), releaseKeyId(first.publicKey));
  assert(/^release-[0-9a-f]{16}$/.test(releaseKeyId(first.publicKey)));
  assert(releaseKeyId(first.publicKey) !== releaseKeyId(second.publicKey));
  const source = releaseConfigSource({
    release: "1.2.3",
    repository: "MarkTripoli/bakery",
    publicKeys: [first.publicKey, second.publicKey],
    protocol: 2,
    stateFormat: 1,
  });
  assert(source.includes(releaseKeyId(first.publicKey)));
  assert(source.includes(releaseKeyId(second.publicKey)));
});

test("an unconfigured repository form is refused before any request", async () => {
  const fake = network(() => new Response(BODY));
  for (const repository of ["MarkTripoli", "a/b/c", "../x", "MarkTripoli/.."]) {
    assertEquals(
      await refusal(() =>
        installFromOrigin({
          root: "/nonexistent",
          release: "1.2.3",
          config: {
            origin: { kind: "github-releases", repository },
            trustRoot: [],
            protocol: 2,
            stateFormat: 1,
          },
          fetch: fake.fetch,
          now: NOW,
          platform: "linux",
          arch: "x64",
        })
      ),
      "DOWNLOAD_ORIGIN_INVALID",
      repository,
    );
  }
  assertEquals(fake.urls, []);
});

test("the signing script refuses a key that is not the published one and never prints the key", async () => {
  const key = testSigningKey();
  const other = testSigningKey();
  const dir = await mkdtemp(join(tmpdir(), "bakery-release-"));
  try {
    const artifact = join(dir, FILE);
    await writeFile(artifact, BODY);
    const failure = await run(
      process.execPath,
      [
        "--experimental-transform-types",
        "--no-warnings",
        SIGN_SCRIPT,
        "--release",
        "1.2.3",
        "--target",
        "linux-x64",
        "--artifact",
        artifact,
        "--protocol-min",
        "2",
        "--protocol-max",
        "2",
        "--state-format",
        "1",
        "--valid-days",
        "90",
        "--out",
        join(dir, "manifest.json"),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          RELEASE_MANIFEST_SIGNING_KEY: key.pem,
          RELEASE_MANIFEST_PUBLIC_KEY: other.publicKey,
        },
      },
    ).then(
      () => undefined,
      (error: { code: number; stdout: string; stderr: string }) => error,
    );
    assert(failure !== undefined, "the script must fail");
    assertEquals(failure.code, 1);
    assertEquals(
      failure.stderr.trim(),
      "The signing key does not match any key in RELEASE_MANIFEST_PUBLIC_KEY.",
    );
    const keyBody = key.pem.split("\n")[1];
    assert(
      !failure.stdout.includes(keyBody) && !failure.stderr.includes(keyBody),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("setup and link need Node.js 24 or newer", () => {
  for (const version of ["24.0.0", "24.23.0", "v25.1.0", "30.0.0"]) {
    assert(meetsNodeRequirement(version), version);
  }
  for (const version of ["22.12.0", "v23.9.0", "2.9.8", "", "x.1.2", "24"]) {
    assert(!meetsNodeRequirement(version), version);
  }
});

test("link in a release build installs that release once and says plainly when it cannot", async () => {
  const key = testSigningKey();
  const dir = await mkdtemp(join(tmpdir(), "bakery-link-release-"));
  try {
    const artifact = join(dir, FILE);
    await writeFile(artifact, BODY);
    const out = join(dir, "manifest.json");
    await signReleaseManifest(
      [
        ...["--release", "1.2.3", "--target", "linux-x64"],
        ...["--artifact", artifact, "--out", out],
        ...["--protocol-min", "2", "--protocol-max", "2"],
        ...["--state-format", "1", "--valid-days", "90"],
      ],
      {
        RELEASE_MANIFEST_SIGNING_KEY: key.pem,
        RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey,
      },
      NOW,
      [key.publicKey],
    );
    const manifest = await readFile(out, "utf8");
    const config: ReleaseConfig = {
      release: "1.2.3",
      origin: { kind: "github-releases", repository: "MarkTripoli/bakery" },
      trustRoot: [{
        keyId: releaseKeyId(key.publicKey),
        publicKey: key.publicKey,
      }],
      protocol: 2,
      stateFormat: 1,
    };
    const published = network((url) =>
      new Response(url.endsWith("/manifest.json") ? manifest : BODY)
    );
    const root = join(dir, "root");
    const link = (
      at: string,
      fake: { fetch: typeof fetch },
      built: ReleaseConfig,
    ) =>
      installForLink({
        root: at,
        host: { config: built, platform: "linux", arch: "x64" },
        fetch: fake.fetch,
        now: NOW,
      });
    await link(root, published, config);
    assertEquals(
      await readFile(join(root, "current", "bakery-worker")),
      Buffer.from(BODY),
    );
    assertEquals(published.urls, [
      `${GITHUB}${BASE}/manifest.json`,
      `${GITHUB}${BASE}/${FILE}`,
    ]);
    await link(root, published, config);
    assertEquals(published.urls.length, 2);

    const missing = network(() => new Response("no", { status: 404 }));
    const empty = join(dir, "empty");
    const failed = await assertRejects(
      () => link(empty, missing, config),
      LinkStepFailed,
    );
    assertEquals(failed.log, join(empty, "install.log"));
    assert(
      (await readFile(failed.log, "utf8")).startsWith(
        "ARTIFACT_DOWNLOAD_INTERRUPTED: ",
      ),
    );

    const unbuilt = network(() => new Response(BODY));
    const refused = await assertRejects(
      () =>
        installForLink({
          root: join(dir, "none"),
          host: undefined,
          fetch: unbuilt.fetch,
          now: NOW,
        }),
      LinkStepFailed,
    );
    assert(refused.message.includes("no release to install from"));
    assertEquals(unbuilt.urls, []);

    const { release: _, ...newest } = config;
    const listed = network((url) =>
      url === LIST
        ? Response.json([listing("1.2.2"), listing("1.2.3")])
        : new Response(url.endsWith("/manifest.json") ? manifest : BODY)
    );
    assertEquals(await link(join(dir, "newest"), listed, newest), "1.2.3");
    assertEquals(listed.urls, [
      LIST,
      `${GITHUB}${BASE}/manifest.json`,
      `${GITHUB}${BASE}/${FILE}`,
    ]);

    for (
      const [name, answer, code] of [
        ["unpublished", () => Response.json([]), "RELEASE_NONE_PUBLISHED"],
        [
          "limited",
          () => new Response("slow down", { status: 403 }),
          "RELEASE_LIST_UNAVAILABLE",
        ],
      ] as const
    ) {
      const refusedList = await assertRejects(
        () => link(join(dir, name), network(answer), newest),
        LinkStepFailed,
      );
      assert(
        (await readFile(refusedList.log, "utf8")).startsWith(`${code}: `),
        code,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the release workflow signs for the protocol the worker speaks", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  assertEquals(
    /^ {2}WORKER_PROTOCOL: "([0-9]+)"$/m.exec(workflow)?.[1],
    String(WORKER_PROTOCOL_VERSION),
  );
});

const SIGNING = [
  ...["--release", "1.2.3", "--protocol-min", "2", "--protocol-max", "2"],
  ...["--state-format", "1", "--valid-days", "90"],
];

const LINUX_TARGETS = SUPPORTED_TARGETS.filter((target) =>
  target.startsWith("linux-")
);

test("one signed manifest installs on every supported Linux architecture", async () => {
  const key = testSigningKey();
  const dir = await mkdtemp(join(tmpdir(), "bakery-release-arch-"));
  try {
    const files = LINUX_TARGETS.map((target) =>
      `bakery-worker-1.2.3-${target}`
    );
    for (const name of files) await writeFile(join(dir, name), BODY);
    const out = join(dir, "manifest.json");
    const signing = {
      RELEASE_MANIFEST_SIGNING_KEY: key.pem,
      RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey,
    };
    await signReleaseManifest(
      [
        ...SIGNING,
        ...LINUX_TARGETS.flatMap((target, at) => [
          "--target",
          target,
          "--artifact",
          join(dir, files[at]!),
        ]),
        ...["--out", out],
      ],
      signing,
      NOW,
      [key.publicKey],
    );
    const manifest = await readFile(out, "utf8");
    const config: ReleaseConfig = {
      origin: { kind: "github-releases", repository: "MarkTripoli/bakery" },
      trustRoot: [{
        keyId: releaseKeyId(key.publicKey),
        publicKey: key.publicKey,
      }],
      protocol: 2,
      stateFormat: 1,
    };
    for (const arch of ["x64", "arm64"]) {
      const published = network((url) =>
        new Response(url.endsWith("/manifest.json") ? manifest : BODY)
      );
      const result = await installFromOrigin({
        root: join(dir, arch),
        release: "1.2.3",
        config,
        fetch: published.fetch,
        now: NOW,
        platform: "linux",
        arch,
      });
      assertEquals(result.status, "installed");
      assertEquals(
        published.urls.at(-1),
        `${GITHUB}${BASE}/bakery-worker-1.2.3-linux-${arch}`,
      );
    }
    const artifact = join(dir, files[0]!);
    for (
      const [pairs, said] of [
        [
          ["--target", "linux-x64", "--target", "linux-arm64"],
          "one --artifact",
        ],
        [
          [
            ...["--target", "linux-x64", "--target", "linux-x64"],
            ...["--artifact", artifact],
          ],
          "each --target once",
        ],
      ] as const
    ) {
      await assertRejects(
        () =>
          signReleaseManifest(
            [...SIGNING, ...pairs, "--artifact", artifact, "--out", out],
            signing,
            NOW,
            [key.publicKey],
          ),
        Error,
        said,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the release workflow builds and signs a worker for every supported Linux architecture", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const signed = [
    ...workflow.matchAll(
      /--target (\S+)\n +--artifact "dist\/bakery-worker-\$RELEASE-(\S+)"/g,
    ),
  ].map(([, target, file]) => {
    assertEquals(file, target);
    return target;
  });
  assertEquals(signed, [...LINUX_TARGETS]);
  assert(
    workflow.includes(
      'cp "dist/bakery-worker-$RELEASE-linux-x64" "dist/bakery-worker-$RELEASE-linux-arm64"',
    ),
  );
});

test("an expired release says it is too old, after as many days as the workflow signs for", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const days = /^ {2}MANIFEST_VALID_DAYS: "([0-9]+)"$/m.exec(workflow)?.[1];
  const said = new BootstrapError("MANIFEST_EXPIRED").message;
  assert(said.includes("too old to install"), said);
  assert(said.includes(`${days} days after a release is published`), said);
});

test("the newest release is the highest full release, or the highest prerelease while there is none", async () => {
  assertEquals(
    await newestOf([
      listing("0.1.0-rc.2"),
      listing("0.1.0-rc.10"),
      listing("0.1.0-rc.9"),
    ]),
    "0.1.0-rc.10",
  );
  assertEquals(
    await newestOf([
      listing("1.3.0-rc.1"),
      listing("1.2.9"),
      listing("1.2.10"),
      listing("1.2.0"),
    ]),
    "1.2.10",
  );
  assertEquals(
    await newestOf([
      listing("2.0.0", { draft: true }),
      listing("1.9.0", { assets: [{ name: "desktop.AppImage" }] }),
      listing("1.8.0", { tag_name: "desktop-1.8.0" }),
      listing("1.0.0"),
    ]),
    "1.0.0",
  );
  assertEquals(await newestOf([]), null);
});

test("the build the server serves trusts a committed key and names no release", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const signedFor = (name: string) =>
    Number(new RegExp(`^ {2}${name}: "([0-9]+)"$`, "m").exec(workflow)?.[1]);
  assert(SHIPPED !== undefined);
  assertEquals(SHIPPED.release, undefined);
  assertEquals(SHIPPED.origin, ORIGIN);
  assertEquals(SHIPPED.protocol, signedFor("WORKER_PROTOCOL"));
  assertEquals(SHIPPED.stateFormat, signedFor("WORKER_STATE_FORMAT"));
  assert(SHIPPED.trustRoot.length > 0);
  for (const key of SHIPPED.trustRoot) {
    assertEquals(key.keyId, releaseKeyId(key.publicKey));
  }
});

test("a release is not signed with a key the served build does not trust", async () => {
  const key = testSigningKey();
  await assertRejects(
    () =>
      signReleaseManifest(
        SIGNING,
        {
          RELEASE_MANIFEST_SIGNING_KEY: key.pem,
          RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey,
        },
        NOW,
      ),
    Error,
    "committed release-config.ts",
  );
});

async function signedRelease(release: string) {
  const key = testSigningKey();
  const dir = await mkdtemp(join(tmpdir(), "bakery-lookup-"));
  try {
    const artifact = join(dir, FILE);
    await writeFile(artifact, BODY);
    const out = join(dir, "manifest.json");
    await signReleaseManifest(
      [
        ...["--release", release, "--target", "linux-x64"],
        ...["--artifact", artifact, "--out", out],
        ...["--protocol-min", "2", "--protocol-max", "2"],
        ...["--state-format", "1", "--valid-days", "90"],
      ],
      {
        RELEASE_MANIFEST_SIGNING_KEY: key.pem,
        RELEASE_MANIFEST_PUBLIC_KEY: key.publicKey,
      },
      NOW,
      [key.publicKey],
    );
    const config: ReleaseConfig = {
      origin: ORIGIN,
      trustRoot: [{
        keyId: releaseKeyId(key.publicKey),
        publicKey: key.publicKey,
      }],
      protocol: 2,
      stateFormat: 1,
    };
    return { config, manifest: await readFile(out, "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the server reports the newest release, asks again after five minutes and keeps its answer through an outage", async () => {
  const signed = await signedRelease("1.2.3");
  let at = NOW.getTime();
  let releases: unknown[] | null = null;
  const fake = network((url) =>
    releases === null
      ? new Response("down", { status: 503 })
      : url.endsWith("/manifest.json")
      ? new Response(signed.manifest)
      : Response.json(releases)
  );
  const lookup = createWorkerReleaseLookup(
    fake.fetch,
    () => at,
    signed.config,
  );
  const unchecked = { workerReleaseState: "unchecked", workerRelease: null };
  assertEquals(await lookup(), unchecked);
  releases = [];
  assertEquals(await lookup(), unchecked);
  at += 30_000;
  assertEquals(await lookup(), {
    workerReleaseState: "none",
    workerRelease: null,
  });
  releases = [listing("1.2.3")];
  at += 5 * 60_000;
  const found = { workerReleaseState: "published", workerRelease: "1.2.3" };
  assertEquals(await Promise.all([lookup(), lookup()]), [found, found]);
  assertEquals(fake.urls, [
    LIST,
    LIST,
    LIST,
    `${GITHUB}${BASE}/manifest.json`,
  ]);
  releases = null;
  at += 5 * 60_000;
  assertEquals(await lookup(), found);
});

test("the server says there is no release when the command could not install the newest one", async () => {
  const signed = await signedRelease("1.2.3");
  const answer = async (config: ReleaseConfig, now: Date, status = 200) => {
    const fake = network((url) =>
      url.endsWith("/manifest.json")
        ? new Response(signed.manifest, { status })
        : Response.json([listing("1.2.3")])
    );
    const lookup = createWorkerReleaseLookup(
      fake.fetch,
      () => now.getTime(),
      config,
    );
    return (await lookup()).workerReleaseState;
  };
  assertEquals(await answer(signed.config, NOW), "published");
  const expired = new Date(NOW.getTime() + 91 * 24 * 60 * 60_000);
  assertEquals(await answer(signed.config, expired), "none");
  assertEquals(await answer({ ...signed.config, protocol: 3 }, NOW), "none");
  const other = await signedRelease("1.2.3");
  assertEquals(await answer(other.config, NOW), "none");
  assertEquals(await answer(signed.config, NOW, 404), "unchecked");
});

test("a full release is still found when newer entries fill the first page", async () => {
  const noise = Array.from(
    { length: 100 },
    (_, index) => listing(`2.0.0-rc.${index}`),
  );
  const fake = network((url) =>
    Response.json(url.endsWith("&page=1") ? noise : [listing("1.2.3")])
  );
  assertEquals(await newestPublishedRelease(ORIGIN, fake.fetch), "1.2.3");
  assertEquals(fake.urls.length, 2);
});
