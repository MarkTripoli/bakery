import { assertEquals, assertRejects } from "@std/assert";
import {
  createSkillSourceAdapter,
  createSkillSourceAdapterForTest,
  type GitCommandInvocation,
  MAX_GIT_ERROR_BYTES,
  readBoundedText,
  SkillSourceAdapterError,
  type SkillSourceProof,
  validatePinnedSkillSource,
} from "../../apps/server/src/modules/catalog/source-adapters.ts";
import {
  MAX_SKILL_ARCHIVE_BYTES,
  MAX_SKILL_ARCHIVE_EXPANDED_BYTES,
  parseGzipUstarArchive,
  TarArchiveError,
  type TarArchiveErrorCode,
} from "../../apps/server/src/modules/catalog/tar-archive.ts";
import {
  createRemoteSkillArchive,
  createRemoteSkillFixture,
  createUstarArchive,
  gzipFixture,
  type RemoteSkillFixture,
  SKILL_MD_ONLY_PATH,
  SKILL_MD_ONLY_SCRIPT,
  SKILL_MD_ONLY_SKILL,
  SKILL_MD_ONLY_TAG,
  startRemoteSkillSourceFixture,
  stopRemoteSkillSourceFixture,
  type UstarFixtureEntry,
} from "../fixtures/remote-skill-source.ts";
import { serveRefusingGit } from "../helpers/git-refusing-server.ts";
import { SERVER_GIT_LAUNCHER } from "../../apps/server/src/platform/server-exec.ts";

const encoder = new TextEncoder();
const locator = "http://127.0.0.1:43127/source";
const etag = '"fixture-revision-1"';

function response(
  archive: Uint8Array,
  options: Readonly<{
    url?: string;
    etag?: string | null;
    status?: number;
    body?: ReadableStream<Uint8Array> | null;
  }> = {},
) {
  const headers = new Headers();
  if (options.etag !== null) headers.set("etag", options.etag ?? etag);
  return {
    status: options.status ?? 200,
    url: options.url ?? locator,
    headers,
    body: options.body === undefined
      ? new Blob([new Uint8Array(archive)]).stream()
      : options.body,
  };
}

async function expectArchiveError(
  compressed: Uint8Array,
  code: TarArchiveErrorCode,
): Promise<void> {
  const error = await assertRejects(
    () => parseGzipUstarArchive(compressed),
    TarArchiveError,
    code,
  );
  assertEquals(error.code, code);
}

function repairHeaderChecksum(archive: Uint8Array, headerOffset = 0): void {
  archive.fill(0x20, headerOffset + 148, headerOffset + 156);
  let checksum = 0;
  for (let index = headerOffset; index < headerOffset + 512; index++) {
    checksum += archive[index];
  }
  const octal = checksum.toString(8).padStart(6, "0");
  archive.set(encoder.encode(octal), headerOffset + 148);
  archive[headerOffset + 154] = 0;
  archive[headerOffset + 155] = 0x20;
}

function fixtureEntries(fixture: RemoteSkillFixture): UstarFixtureEntry[] {
  return [
    { path: "manifest.json", content: fixture.manifestBytes },
    ...fixture.files.map((file) => ({
      path: file.path,
      content: file.content,
      mode: file.isExecutable ? 0o755 : 0o644,
    })),
  ];
}

async function proofFromArchive(
  compressed: Uint8Array,
): Promise<SkillSourceProof> {
  return {
    sourceType: "url",
    normalizedLocator: "https://source.example/skill.tar.gz",
    requestedRevision: etag,
    sourceRevision: etag,
    sourceProofDigest: "f".repeat(64),
    normalizedPath: "",
    inventory: await parseGzipUstarArchive(compressed, undefined, {
      manifestRequired: false,
    }),
  };
}

async function expectSourceError(
  work: () => Promise<unknown>,
  code: SkillSourceAdapterError["code"],
): Promise<void> {
  const error = await assertRejects(work, SkillSourceAdapterError, code);
  assertEquals(error.code, code);
}

async function processesNaming(text: string): Promise<string> {
  const found = await new Deno.Command("/usr/bin/pgrep", {
    args: ["-af", text],
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(found.stdout).trim();
}

Deno.test("a git fetch that times out leaves no git process behind, under the server's own run grant", async () => {
  const held: Promise<void>[] = [];
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => undefined },
    async () => {
      held.push(hold);
      await hold;
      return new Response(null, { status: 503 });
    },
  );
  const url =
    `http://127.0.0.1:${server.addr.port}/hung-${crypto.randomUUID()}.git`;
  try {
    const child = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        `--allow-run=${SERVER_GIT_LAUNCHER}`,
        "--allow-net",
        "--allow-read",
        "--allow-env",
        "--allow-sys",
        "--allow-write",
        new URL("../helpers/git-timeout-restricted.child.ts", import.meta.url)
          .pathname,
        url,
      ],
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(20_000),
    }).output();
    assertEquals(
      new TextDecoder().decode(child.stdout).trim(),
      "SOURCE_TIMEOUT",
      new TextDecoder().decode(child.stderr),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assertEquals(await processesNaming(url), "");
  } finally {
    release();
    await server.shutdown();
  }
});

Deno.test("what is kept of git's error output is capped, however much it writes", async () => {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let sent = 0;
  const flood = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= 64 * 1024 * 1024) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const kept = await readBoundedText(flood, MAX_GIT_ERROR_BYTES);
  assertEquals(sent, 64 * 1024 * 1024);
  assertEquals(kept.length, MAX_GIT_ERROR_BYTES);
});

Deno.test("real loopback HTTP proves strong ETag, mutation, validation, and bounds", async () => {
  const fixture = await startRemoteSkillSourceFixture();
  try {
    // Every ordinary fetch gets a generous deadline: a loaded host can take
    // longer than 100 ms to answer, which is a timeout this test does not mean.
    // Only the one fetch that is meant to time out gets the short one.
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 5_000,
    });
    const impatient = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 100,
    });
    const first = await adapter.fetchPinnedSource({
      sourceType: "url",
      locator: fixture.archiveUrl,
      requestedRevision: fixture.etag,
    });
    const validated = await validatePinnedSkillSource({
      proof: first,
      skillId: "22222222-2222-4222-8222-222222222222",
      revision: 1,
      registeredLicense: "MIT",
    });
    assertEquals(validated.proof.sourceRevision, fixture.etag);
    assertEquals(validated.version.files[0].path, "SKILL.md");

    await fixture.useSecondArchive();
    const mutated = await adapter.fetchPinnedSource({
      sourceType: "url",
      locator: fixture.archiveUrl,
      requestedRevision: fixture.etag,
      expectedSourceRevision: first.sourceRevision,
    });
    assertEquals(mutated.sourceRevision, first.sourceRevision);
    assertEquals(mutated.sourceProofDigest === first.sourceProofDigest, false);

    const invalid = await adapter.fetchPinnedSource({
      sourceType: "url",
      locator: fixture.invalidArchiveUrl,
      requestedRevision: fixture.etag,
    });
    await expectSourceError(
      () =>
        validatePinnedSkillSource({
          proof: invalid,
          skillId: "22222222-2222-4222-8222-222222222222",
          revision: 1,
          registeredLicense: "MIT",
        }),
      "SOURCE_INVALID",
    );
    await expectSourceError(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "url",
          locator: fixture.redirectArchiveUrl,
          requestedRevision: fixture.etag,
        }),
      "SOURCE_UNAVAILABLE",
    );
    await expectSourceError(
      () =>
        impatient.fetchPinnedSource({
          sourceType: "url",
          locator: fixture.timeoutArchiveUrl,
          requestedRevision: fixture.etag,
        }),
      "SOURCE_TIMEOUT",
    );
    await expectSourceError(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "url",
          locator: fixture.oversizedArchiveUrl,
          requestedRevision: fixture.etag,
        }),
      "SOURCE_LIMIT_EXCEEDED",
    );
    const observations = await fixture.observations();
    assertEquals(
      observations.filter((item) => item.path === "/archive").map((item) =>
        item.ifMatch
      ),
      [fixture.etag, fixture.etag],
    );
  } finally {
    await stopRemoteSkillSourceFixture(fixture);
  }
});

Deno.test("real smart HTTP Git pins the first commit across tag mutation", async () => {
  const fixture = await startRemoteSkillSourceFixture();
  try {
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 5_000,
    });
    const first = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: "v1",
    });
    assertEquals(first.sourceRevision, fixture.initialCommit);
    const validated = await validatePinnedSkillSource({
      proof: first,
      skillId: "22222222-2222-4222-8222-222222222222",
      revision: 1,
      registeredLicense: "MIT",
    });
    assertEquals(validated.version.files[0].path, "SKILL.md");

    await fixture.moveTagToSecondCommit();
    const retry = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: "v1",
      expectedSourceRevision: first.sourceRevision,
    });
    assertEquals(retry.sourceRevision, fixture.initialCommit);
    assertEquals(retry.sourceProofDigest, first.sourceProofDigest);
    const moved = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: "v1",
    });
    assertEquals(moved.sourceRevision, fixture.secondCommit);
    assertEquals(moved.sourceProofDigest === first.sourceProofDigest, false);
    const observations = await fixture.observations();
    assertEquals(
      observations.some((item) =>
        item.path.startsWith(
          "/repository.git/info/refs?service=git-upload-pack",
        )
      ),
      true,
    );
    assertEquals(
      observations.some((item) =>
        item.path === "/repository.git/git-upload-pack"
      ),
      true,
    );
  } finally {
    await stopRemoteSkillSourceFixture(fixture);
  }
});

Deno.test("real smart HTTP Git that honours the blob filter still imports every file", async () => {
  const fixture = await startRemoteSkillSourceFixture({
    allowBlobFilter: true,
  });
  try {
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 5_000,
    });
    const proof = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: "v1",
    });
    assertEquals(proof.sourceRevision, fixture.initialCommit);
    assertEquals(
      new TextDecoder().decode(proof.inventory.files[0]?.content),
      "# Remote skill\n",
    );
    const validated = await validatePinnedSkillSource({
      proof,
      skillId: "22222222-2222-4222-8222-222222222222",
      revision: 1,
      registeredLicense: "MIT",
    });
    assertEquals(validated.version.files[0].path, "SKILL.md");
  } finally {
    await stopRemoteSkillSourceFixture(fixture);
  }
});

Deno.test("a SKILL.md folder with no manifest.json imports from a Git server that honours the blob filter", async () => {
  const fixture = await startRemoteSkillSourceFixture({
    allowBlobFilter: true,
  });
  try {
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 5_000,
    });
    const proof = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: SKILL_MD_ONLY_TAG,
      path: SKILL_MD_ONLY_PATH,
    });
    const validated = await validatePinnedSkillSource({
      proof,
      skillId: "22222222-2222-4222-8222-222222222222",
      revision: 1,
      registeredLicense: "MIT",
    });
    assertEquals(validated.version.entryPath, "SKILL.md");
    assertEquals(validated.version.manifest.name, "plain-skill");
    assertEquals(
      validated.version.manifest.description,
      "A skill folder in the standard agent-skills layout, with no manifest.json.",
    );
    assertEquals(validated.version.manifest.license, "MIT");
    assertEquals(
      validated.version.files.map((file) => [
        file.path,
        file.mediaType,
        file.isExecutable,
        new TextDecoder().decode(file.content),
      ]),
      [
        ["SKILL.md", "text/markdown", false, SKILL_MD_ONLY_SKILL],
        ["scripts/run.py", "text/x-python", true, SKILL_MD_ONLY_SCRIPT],
      ],
    );
  } finally {
    await stopRemoteSkillSourceFixture(fixture);
  }
});

Deno.test("a folder with neither manifest.json nor a SKILL.md naming the skill is refused", async () => {
  const noSkill = await gzipFixture(createUstarArchive([
    { path: "README.md", content: encoder.encode("# Not a skill\n") },
  ]));
  const noName = await gzipFixture(createUstarArchive([
    {
      path: "SKILL.md",
      content: encoder.encode("---\ndescription: nameless\n---\n# Skill\n"),
    },
  ]));
  const noFrontMatter = await gzipFixture(createUstarArchive([
    { path: "SKILL.md", content: encoder.encode("# Skill\n") },
  ]));
  for (const archive of [noSkill, noName, noFrontMatter]) {
    await assertRejects(
      async () =>
        await validatePinnedSkillSource({
          proof: await proofFromArchive(archive),
          skillId: "22222222-2222-4222-8222-222222222222",
          revision: 1,
          registeredLicense: "MIT",
        }),
      SkillSourceAdapterError,
      "SOURCE_INVALID",
    );
  }
});

Deno.test("a branch or tag the Git server does not have fails at once as not found", async () => {
  const fixture = await startRemoteSkillSourceFixture({
    allowBlobFilter: true,
  });
  try {
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      timeoutMs: 5_000,
    });
    await expectSourceError(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "git",
          locator: fixture.gitUrl,
          requestedRevision: "no-such-tag",
        }),
      "SOURCE_REVISION_NOT_FOUND",
    );
    const proof = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: "v1",
    });
    assertEquals(proof.sourceRevision, fixture.initialCommit);
    await expectSourceError(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "git",
          locator: fixture.gitUrl,
          requestedRevision: "0123456789abcdef0123456789abcdef01234567",
        }),
      "SOURCE_UNAVAILABLE",
    );
    const refusing = serveRefusingGit();
    try {
      await expectSourceError(
        () =>
          adapter.fetchPinnedSource({
            sourceType: "git",
            locator: refusing.url,
            requestedRevision: "0123456789abcdef0123456789abcdef01234567",
          }),
        "SOURCE_REVISION_NOT_FOUND",
      );
    } finally {
      await refusing.close();
    }
    const closed = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const deadPort = (closed.addr as Deno.NetAddr).port;
    closed.close();
    await expectSourceError(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "git",
          locator: `http://127.0.0.1:${deadPort}/repository.git`,
          requestedRevision: "0123456789abcdef0123456789abcdef01234567",
        }),
      "SOURCE_UNAVAILABLE",
    );
    const byUpperCaseCommit = await adapter.fetchPinnedSource({
      sourceType: "git",
      locator: fixture.gitUrl,
      requestedRevision: fixture.initialCommit.toUpperCase(),
    });
    assertEquals(byUpperCaseCommit.sourceRevision, fixture.initialCommit);
  } finally {
    await stopRemoteSkillSourceFixture(fixture);
  }
});

Deno.test("production source policy rejects credentials, mutable URL parts, and insecure origins", async () => {
  const adapter = createSkillSourceAdapterForTest({
    httpFetch: () => {
      throw new Error("FETCH_MUST_NOT_RUN");
    },
  });
  const rejected = [
    "http://source.example/archive.tar.gz",
    "https://user@source.example/archive.tar.gz",
    "https://user:secret@source.example/archive.tar.gz",
    "https://source.example:444/archive.tar.gz",
    "https://source.example/archive.tar.gz?revision=one",
    "https://source.example/archive.tar.gz#fragment",
    "file:///tmp/archive.tar.gz",
  ];
  for (const rejectedLocator of rejected) {
    await assertRejects(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "url",
          locator: rejectedLocator,
          requestedRevision: etag,
        }),
      SkillSourceAdapterError,
      "SOURCE_ORIGIN_REJECTED",
    );
  }

  const production = createSkillSourceAdapter();
  await assertRejects(
    () =>
      production.fetchPinnedSource({
        sourceType: "url",
        locator,
        requestedRevision: etag,
      }),
    SkillSourceAdapterError,
    "SOURCE_ORIGIN_REJECTED",
  );
});

Deno.test("HTTP proof rejects redirects, weak or changed revisions, and oversized bodies", async () => {
  const fixture = await createRemoteSkillFixture();
  const archive = await createRemoteSkillArchive(fixture);
  for (
    const sourceResponse of [
      response(archive, { url: "http://127.0.0.1:43127/redirected" }),
      response(archive, { etag: 'W/"fixture-revision-1"' }),
      response(archive, { etag: '"fixture-revision-2"' }),
      response(archive, { etag: null }),
      response(archive, { status: 412 }),
    ]
  ) {
    const adapter = createSkillSourceAdapterForTest({
      allowInsecureLoopback: true,
      httpFetch: () => Promise.resolve(sourceResponse),
    });
    await assertRejects(
      () =>
        adapter.fetchPinnedSource({
          sourceType: "url",
          locator,
          requestedRevision: etag,
        }),
      SkillSourceAdapterError,
    );
  }

  const oversized = new Uint8Array(MAX_SKILL_ARCHIVE_BYTES + 1);
  const adapter = createSkillSourceAdapterForTest({
    allowInsecureLoopback: true,
    httpFetch: () => Promise.resolve(response(oversized)),
  });
  await assertRejects(
    () =>
      adapter.fetchPinnedSource({
        sourceType: "url",
        locator,
        requestedRevision: etag,
      }),
    SkillSourceAdapterError,
    "SOURCE_LIMIT_EXCEEDED",
  );
});

Deno.test("HTTP and Git proof time out through injected bounded operations", async () => {
  const waitForAbort = (signal: AbortSignal): Promise<never> =>
    new Promise((_, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(new Error("ABORTED_BY_TEST_BUDGET")),
        { once: true },
      );
    });
  const http = createSkillSourceAdapterForTest({
    allowInsecureLoopback: true,
    timeoutMs: 10,
    httpFetch: (_url, init) => waitForAbort(init.signal),
  });
  await assertRejects(
    () =>
      http.fetchPinnedSource({
        sourceType: "url",
        locator,
        requestedRevision: etag,
      }),
    SkillSourceAdapterError,
    "SOURCE_TIMEOUT",
  );

  const git = createSkillSourceAdapterForTest({
    allowInsecureLoopback: true,
    timeoutMs: 10,
    gitRunner: {
      run: (invocation: GitCommandInvocation) =>
        waitForAbort(invocation.signal),
    },
    makeTempDirectory: () => Promise.resolve("/tmp/source-timeout-fixture"),
    removeDirectory: () => Promise.resolve(),
  });
  await assertRejects(
    () =>
      git.fetchPinnedSource({
        sourceType: "git",
        locator: "http://127.0.0.1:43127/repository.git",
        requestedRevision: "v1",
      }),
    SkillSourceAdapterError,
    "SOURCE_TIMEOUT",
  );
});

Deno.test("gzip USTAR rejects compressed, expanded, header, and trailer violations", async () => {
  await expectArchiveError(
    new Uint8Array(MAX_SKILL_ARCHIVE_BYTES + 1),
    "ARCHIVE_COMPRESSED_LIMIT",
  );
  await expectArchiveError(
    await gzipFixture(new Uint8Array(MAX_SKILL_ARCHIVE_EXPANDED_BYTES + 1)),
    "ARCHIVE_EXPANDED_LIMIT",
  );

  const fixture = await createRemoteSkillFixture();
  const badChecksum = createUstarArchive(fixtureEntries(fixture));
  badChecksum[0] ^= 1;
  await expectArchiveError(
    await gzipFixture(badChecksum),
    "ARCHIVE_TAR_HEADER",
  );

  const base256Size = createUstarArchive(fixtureEntries(fixture));
  base256Size[124] = 0x80;
  repairHeaderChecksum(base256Size);
  await expectArchiveError(
    await gzipFixture(base256Size),
    "ARCHIVE_TAR_HEADER",
  );

  const valid = await createRemoteSkillArchive(fixture);
  const badTrailer = valid.slice();
  badTrailer[badTrailer.length - 8] ^= 1;
  await expectArchiveError(badTrailer, "ARCHIVE_GZIP_TRAILER");

  const concatenated = new Uint8Array(valid.byteLength * 2);
  concatenated.set(valid);
  concatenated.set(valid, valid.byteLength);
  await expectArchiveError(concatenated, "ARCHIVE_GZIP_STREAM");
});

Deno.test("gzip USTAR rejects manifest, entry, count, type, collision, and end violations", async () => {
  const manifestTooLarge = await gzipFixture(createUstarArchive([
    {
      path: "manifest.json",
      content: new Uint8Array(262_145),
    },
  ]));
  await expectArchiveError(manifestTooLarge, "ARCHIVE_MANIFEST_LIMIT");

  const entryTooLarge = await gzipFixture(createUstarArchive([
    { path: "manifest.json", content: encoder.encode("{}") },
    { path: "SKILL.md", content: new Uint8Array(10 * 1024 * 1024 + 1) },
  ]));
  await expectArchiveError(entryTooLarge, "ARCHIVE_ENTRY_LIMIT");

  const manyEntries: UstarFixtureEntry[] = [
    { path: "manifest.json", content: encoder.encode("{}") },
  ];
  for (let index = 0; index < 257; index++) {
    manyEntries.push({ path: `files/${index}`, content: new Uint8Array() });
  }
  await expectArchiveError(
    await gzipFixture(createUstarArchive(manyEntries)),
    "ARCHIVE_ENTRY_COUNT",
  );

  await expectArchiveError(
    await gzipFixture(createUstarArchive([
      { path: "manifest.json", content: encoder.encode("{}") },
      {
        path: "link",
        content: new Uint8Array(),
        type: 0x32,
        linkName: "SKILL.md",
      },
    ])),
    "ARCHIVE_ENTRY_TYPE",
  );

  await expectArchiveError(
    await gzipFixture(createUstarArchive([
      { path: "manifest.json", content: encoder.encode("{}") },
      { path: "Straße.md", content: new Uint8Array() },
      { path: "STRASSE.md", content: new Uint8Array() },
    ])),
    "ARCHIVE_PATH_COLLISION",
  );

  const fixture = await createRemoteSkillFixture();
  const truncated = createUstarArchive(fixtureEntries(fixture)).slice(
    0,
    512 + Math.floor(fixture.manifestBytes.byteLength / 2),
  );
  await expectArchiveError(
    await gzipFixture(truncated),
    "ARCHIVE_TRUNCATED",
  );

  const badPadding = createUstarArchive(fixtureEntries(fixture));
  const paddingOffset = 512 + fixture.manifestBytes.byteLength;
  badPadding[paddingOffset] = 1;
  await expectArchiveError(
    await gzipFixture(badPadding),
    "ARCHIVE_TAR_HEADER",
  );

  await expectArchiveError(
    await gzipFixture(createUstarArchive([
      { path: "manifest.json", content: encoder.encode("{}") },
      { path: "../escape", content: new Uint8Array() },
    ])),
    "ARCHIVE_PATH",
  );

  await expectArchiveError(
    await createRemoteSkillArchive(fixture, { endBlocks: 1 }),
    "ARCHIVE_END",
  );
  await expectArchiveError(
    await createRemoteSkillArchive(fixture, {
      trailingTarBytes: new Uint8Array([1]),
    }),
    "ARCHIVE_END",
  );
});

async function archiveWithTool(
  build: (directory: string) => string[] | Promise<string[]>,
): Promise<Uint8Array> {
  const directory = await Deno.makeTempDir({ prefix: "bakery-74-tar-" });
  try {
    const top = `${directory}/my-skill-0a1b2c3`;
    await Deno.mkdir(`${top}/references/${"deep".repeat(30)}`, {
      recursive: true,
    });
    await Deno.writeTextFile(`${top}/manifest.json`, "{}");
    await Deno.writeTextFile(`${top}/SKILL.md`, "# Skill\n");
    await Deno.writeTextFile(
      `${top}/references/${"deep".repeat(30)}/notes.md`,
      "notes\n",
    );
    const [command, ...args] = await build(directory);
    const made = await new Deno.Command(command, {
      args,
      cwd: directory,
      stdout: "null",
      stderr: "piped",
    }).output();
    assertEquals(made.success, true, new TextDecoder().decode(made.stderr));
    return await Deno.readFile(`${directory}/out.tar.gz`);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
}

const LONG_NOTES = `references/${"deep".repeat(30)}/notes.md`;

Deno.test("ordinary tar.gz archives inventory without their shared top folder: GNU default, pax, and git archive", async () => {
  const gnu = await archiveWithTool(() => [
    "tar",
    "--format=gnu",
    "-czf",
    "out.tar.gz",
    "my-skill-0a1b2c3",
  ]);
  const pax = await archiveWithTool(() => [
    "tar",
    "--format=pax",
    "-czf",
    "out.tar.gz",
    "my-skill-0a1b2c3",
  ]);
  const git = await archiveWithTool(async (directory) => {
    const top = `${directory}/my-skill-0a1b2c3`;
    for (
      const args of [
        ["init", "-q"],
        ["add", "."],
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.invalid",
          "commit",
          "-qm",
          "skill",
        ],
      ]
    ) {
      const step = await new Deno.Command("git", { args, cwd: top }).output();
      assertEquals(step.success, true);
    }
    return [
      "git",
      "-C",
      top,
      "archive",
      "--format=tar.gz",
      "--prefix=owner-my-skill-0a1b2c3/",
      "-o",
      `${directory}/out.tar.gz`,
      "HEAD",
    ];
  });
  for (const archive of [gnu, pax, git]) {
    const inventory = await parseGzipUstarArchive(archive, undefined, {
      stripSharedTopFolder: true,
    });
    assertEquals(inventory.manifest, {});
    assertEquals(
      inventory.files.map((file) => file.path).sort(),
      ["SKILL.md", LONG_NOTES],
    );
  }
  const selected = await parseGzipUstarArchive(git, "references", {
    manifestRequired: false,
    stripSharedTopFolder: true,
  });
  assertEquals(selected.files.map((file) => file.path), [
    `${"deep".repeat(30)}/notes.md`,
  ]);
});

Deno.test("ordinary archives QA found refused or emptied now inventory as expected", async () => {
  const accented = await archiveWithTool(async (directory) => {
    await Deno.writeTextFile(
      `${directory}/my-skill-0a1b2c3/résumé-übersicht.md`,
      "accented\n",
    );
    return ["tar", "--format=posix", "-czf", "out.tar.gz", "my-skill-0a1b2c3"];
  });
  const accentedFiles = (await parseGzipUstarArchive(accented, undefined, {
    stripSharedTopFolder: true,
  })).files.map((file) => file.path);
  assertEquals(accentedFiles.includes("résumé-übersicht.md"), true);

  const named = await archiveWithTool(() => [
    "tar",
    "--format=ustar",
    "-b",
    "1",
    "-czf",
    "out.tar.gz",
    "my-skill-0a1b2c3/SKILL.md",
    "my-skill-0a1b2c3/manifest.json",
  ]);
  assertEquals(
    (await parseGzipUstarArchive(named, "my-skill-0a1b2c3", {
      manifestRequired: false,
      stripSharedTopFolder: true,
    })).files.map((file) => file.path),
    ["SKILL.md"],
  );

  const dotted = await archiveWithTool(() => [
    "tar",
    "-C",
    "my-skill-0a1b2c3",
    "-czf",
    "out.tar.gz",
    ".",
  ]);
  assertEquals(
    (await parseGzipUstarArchive(dotted, undefined, {
      stripSharedTopFolder: true,
    })).files.map((file) => file.path).sort(),
    ["SKILL.md", LONG_NOTES],
  );

  const bigIds = await archiveWithTool(() => [
    "tar",
    "--format=gnu",
    "--owner=builder:1869000000",
    "--group=builder:1869000000",
    "-czf",
    "out.tar.gz",
    "my-skill-0a1b2c3",
  ]);
  assertEquals(
    (await parseGzipUstarArchive(bigIds, undefined, {
      stripSharedTopFolder: true,
    })).files.length,
    2,
  );

  const repository = await archiveWithTool(async (directory) => {
    const other = `${directory}/my-skill-0a1b2c3/other`;
    await Deno.mkdir(other);
    for (let index = 0; index < 600; index++) {
      await Deno.writeTextFile(`${other}/${index}.txt`, "x");
    }
    return ["tar", "-czf", "out.tar.gz", "my-skill-0a1b2c3"];
  });
  assertEquals(
    (await parseGzipUstarArchive(repository, "references", {
      manifestRequired: false,
      stripSharedTopFolder: true,
    })).files.map((file) => file.path),
    [`${"deep".repeat(30)}/notes.md`],
  );
});

Deno.test("a chosen folder never imports a same-named folder deeper in an archive with no shared top folder", async () => {
  for (const nested of ["vendor", "examples"]) {
    const archive = await archiveWithTool(async (directory) => {
      const root = `${directory}/repo`;
      await Deno.mkdir(`${root}/${nested}/skills/foo`, { recursive: true });
      await Deno.writeTextFile(`${root}/README.md`, "readme\n");
      await Deno.writeTextFile(
        `${root}/${nested}/skills/foo/SKILL.md`,
        "# nested\n",
      );
      return ["tar", "-C", root, "-czf", "out.tar.gz", "."];
    });
    const inventory = await parseGzipUstarArchive(archive, "skills/foo", {
      manifestRequired: false,
      stripSharedTopFolder: true,
    });
    assertEquals(inventory.files, [], nested);
  }
});

Deno.test("without the strip option a top folder stays in every path, and a link in an ordinary archive is still refused", async () => {
  const gnu = await archiveWithTool(() => [
    "tar",
    "-czf",
    "out.tar.gz",
    "my-skill-0a1b2c3",
  ]);
  const kept = await parseGzipUstarArchive(gnu, undefined, {
    manifestRequired: false,
  });
  assertEquals(
    kept.files.every((file) => file.path.startsWith("my-skill-0a1b2c3/")),
    true,
  );
  const linked = await archiveWithTool(async (directory) => {
    const linkedUp = await new Deno.Command("ln", {
      args: ["-s", "SKILL.md", `${directory}/my-skill-0a1b2c3/again.md`],
    }).output();
    assertEquals(linkedUp.success, true);
    return ["tar", "-czf", "out.tar.gz", "my-skill-0a1b2c3"];
  });
  const error = await assertRejects(
    () =>
      parseGzipUstarArchive(linked, undefined, { stripSharedTopFolder: true }),
    TarArchiveError,
  );
  assertEquals(error.code, "ARCHIVE_ENTRY_TYPE");
});

Deno.test("complete inventory, executable bit, and registered license use shared validation", async () => {
  const fixture = await createRemoteSkillFixture();
  const archiveWithUndeclaredFile = await createRemoteSkillArchive(fixture, {
    extraEntries: [{
      path: "undeclared.txt",
      content: encoder.encode("not declared"),
    }],
  });
  await assertRejects(
    async () =>
      await validatePinnedSkillSource({
        proof: await proofFromArchive(archiveWithUndeclaredFile),
        skillId: "22222222-2222-4222-8222-222222222222",
        revision: 1,
        registeredLicense: "MIT",
      }),
    SkillSourceAdapterError,
    "SOURCE_INVALID",
  );

  const tar = createUstarArchive([
    { path: "manifest.json", content: fixture.manifestBytes },
    { path: "SKILL.md", content: fixture.files[0].content, mode: 0o755 },
  ]);
  await assertRejects(
    async () =>
      await validatePinnedSkillSource({
        proof: await proofFromArchive(await gzipFixture(tar)),
        skillId: "22222222-2222-4222-8222-222222222222",
        revision: 1,
        registeredLicense: "MIT",
      }),
    SkillSourceAdapterError,
    "SOURCE_INVALID",
  );
  await assertRejects(
    async () =>
      await validatePinnedSkillSource({
        proof: await proofFromArchive(await createRemoteSkillArchive(fixture)),
        skillId: "22222222-2222-4222-8222-222222222222",
        revision: 1,
        registeredLicense: "Apache-2.0",
      }),
    SkillSourceAdapterError,
    "SOURCE_INVALID",
  );
});
