import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  chmod,
  lstat,
  readdir,
  rm,
  mkdir,
  writeFile,
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import { isAlreadyExists, isNotFound } from "@bakery/config/process";
import { REPOSITORY_INSPECTION_LIMITS as LIMITS } from "../../packages/config/src/env.ts";
import {
  deriveRepositoryInspectionConfig,
  inspectTrustedRepositorySource,
  RepositoryInspectionError,
  repositoryInspectionSourceMetadata,
} from "../../apps/server/src/modules/projects/repository-inspect.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  detectCheckHostDefaults,
  sourcePackageFiles,
} from "../../apps/server/src/modules/projects/check-host-rules.ts";
import { detectPreviewCommandDefault } from "../../apps/server/src/modules/projects/preview-command-rules.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import {
  inspectionDigest,
  loadRepositoryInspectionSource,
  removeRepositoryInspectionDirectory,
  repositoryInspectionFault,
} from "../../apps/worker/src/repository-inspection-source.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import {
  RepositoryInspectionJobInputSchema,
  RepositoryInspectionReceiptSchema,
  RepositoryInspectionSourceChunkSchema,
  RepositoryInspectionSourceEnvelopeSchema,
} from "../../packages/contracts/src/repository-inspection.ts";
import type {
  RepositoryInspectionJobInput,
  RepositoryInspectionReceipt,
  RepositoryInspectionSourceChunk,
  RepositoryInspectionSourceEnvelope,
} from "../../packages/contracts/src/repository-inspection.ts";
import process from "node:process";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { makeTempDir } from "../helpers/temp.ts";

const scope = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  applicationId: "00000000-0000-4000-8000-000000000002",
  repositoryId: "00000000-0000-4000-8000-000000000003",
};
const baseline = {
  schemaVersion: 1 as const,
  workflow: { kind: "fixed" as const },
  branches: { base: "main", allowedPatterns: ["feature/*"] },
  worktree: { root: ".bakery/worktrees" },
};
const encoder = new TextEncoder();
const encode = (bytes: Uint8Array): string => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
};

async function git(
  cwd: string,
  args: string[],
  input?: Uint8Array,
): Promise<string> {
  const running = promisify(execFile)("/usr/bin/git", args, {
    cwd,
    env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  running.child.stdin?.end(input);
  return (await running).stdout.trim();
}
/**
 * The inspector refuses a repository that anyone but its owner can write. git
 * creates what it writes under the host's umask (0002 on an account with a
 * private group), so the fixture drops group and other write before it is read.
 */
async function ownerOnlyWritable(path: string): Promise<void> {
  const info = await lstat(path);
  await chmod(path, (info.mode & 0o7777) & ~0o022);
  if (info.isDirectory()) {
    for (const name of await readdir(path)) {
      await ownerOnlyWritable(`${path}/${name}`);
    }
  }
}
const ROOT_OWNED_STICKY_TEMP = "/tmp";
async function unprovableAncestor(parent: string): Promise<string | false> {
  const uid = process.getuid?.() ?? null;
  const parts = parent.split("/");
  for (let depth = 1; depth <= parts.length; depth++) {
    const ancestor = parts.slice(0, depth).join("/") || "/";
    const info = await lstat(ancestor);
    const writableByOthers = (info.mode & 0o022) !== 0;
    const rootSticky = info.uid === 0 && (info.mode & 0o1000) !== 0;
    if (
      !info.isDirectory() || (info.uid !== 0 && info.uid !== uid) ||
      (writableByOthers && !rootSticky)
    ) {
      return `this host shows ${ancestor} as uid ${info.uid} mode ${
        (info.mode & 0o7777).toString(8)
      }, so no fixture under it has provable ancestors`;
    }
  }
  return false;
}
const FIXTURE_ANCESTORS_UNPROVABLE = await unprovableAncestor(
  await realpath(ROOT_OWNED_STICKY_TEMP),
);
const needsProvableAncestors = { skip: FIXTURE_ANCESTORS_UNPROVABLE };
async function bareRepositoryDirectory(prefix: string): Promise<string> {
  return await makeTempDir({
    prefix,
    dir: await realpath(ROOT_OWNED_STICKY_TEMP),
  });
}
const object = (cwd: string, type: string, bytes: Uint8Array) =>
  git(cwd, ["hash-object", "-w", "-t", type, "--stdin"], bytes);
const treeEntry = (name: string, id: string): Uint8Array => {
  const header = encoder.encode(`100644 ${name}\0`);
  const result = new Uint8Array(header.length + 20);
  result.set(header);
  result.set(
    Uint8Array.from(id.match(/../g)!, (byte) => parseInt(byte, 16)),
    header.length,
  );
  return result;
};
const commit = (tree: string, message = "fixture\n") =>
  encoder.encode(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1 +0000\ncommitter Fixture <fixture@example.invalid> 1 +0000\n\n${message}`,
  );
const mapping = (path: string, snapshotSha: string) => ({
  bareRepositoryPath: path,
  snapshotSha,
  mappingRevision: "native-review-regression-1",
  mappingDigest: "a".repeat(64),
});

const modeEntry = (mode: string, name: string, id: string): Uint8Array => {
  const header = encoder.encode(`${mode} ${name}\0`);
  const result = new Uint8Array(header.length + 20);
  result.set(header);
  result.set(
    Uint8Array.from(id.match(/../g)!, (byte) => parseInt(byte, 16)),
    header.length,
  );
  return result;
};
const joinEntries = (entries: Uint8Array[]): Uint8Array => {
  const sorted = [...entries].sort((left, right) => {
    const a = new TextDecoder().decode(left.subarray(left.indexOf(32) + 1));
    const b = new TextDecoder().decode(right.subarray(right.indexOf(32) + 1));
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const bytes = new Uint8Array(sorted.reduce((size, e) => size + e.length, 0));
  let offset = 0;
  for (const entry of sorted) {
    bytes.set(entry, offset);
    offset += entry.length;
  }
  return bytes;
};

test("inspection rejects an oversized commit and a snapshot that is not a commit", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory("inspection-object-limits-");
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const blob = await object(
      directory,
      "blob",
      encoder.encode("const answer = 42;\n"),
    );
    const tree = await object(directory, "tree", treeEntry("main.js", blob));
    const oversizedCommit = await object(
      directory,
      "commit",
      commit(tree, "x".repeat(2 * LIMITS.fileBytes)),
    );
    await ownerOnlyWritable(directory);
    const limit = await assertRejects(
      () =>
        inspectTrustedRepositorySource(
          scope,
          mapping(directory, oversizedCommit),
        ),
      RepositoryInspectionError,
      "source_limit",
    );
    assertEquals(limit.code, "source_limit");
    const invalid = await assertRejects(
      () => inspectTrustedRepositorySource(scope, mapping(directory, blob)),
      RepositoryInspectionError,
      "source_invalid",
    );
    assertEquals(invalid.code, "source_invalid");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("inspection of a large repository reads only manifests and the files they check, and names what it skipped", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory("inspection-selective-read-");
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const filler = await object(directory, "blob", new Uint8Array(4096));
    const wide = await object(
      directory,
      "tree",
      joinEntries(
        Array.from(
          { length: 2048 },
          (_, index) =>
            treeEntry(`file-${String(index).padStart(5, "0")}.txt`, filler),
        ),
      ),
    );
    const checked = await object(
      directory,
      "blob",
      encoder.encode("const answer = 42;\n"),
    );
    const manifest = await object(
      directory,
      "blob",
      encoder.encode(
        JSON.stringify({ scripts: { check: "node --check main.js" } }),
      ),
    );
    const huge = await object(
      directory,
      "blob",
      new Uint8Array(LIMITS.fileBytes + 1),
    );
    const linkTarget = await object(
      directory,
      "blob",
      encoder.encode("main.js"),
    );
    const root = await object(
      directory,
      "tree",
      joinEntries([
        treeEntry("package.json", manifest),
        treeEntry("main.js", checked),
        treeEntry("big.bin", huge),
        modeEntry("40000", "data", wide),
        modeEntry("120000", "link.js", linkTarget),
        modeEntry("160000", "vendor", checked),
        modeEntry(
          "40000",
          "nested",
          await object(
            directory,
            "tree",
            treeEntry("package.json", huge),
          ),
        ),
      ]),
    );
    const snapshot = await object(directory, "commit", commit(root));
    await ownerOnlyWritable(directory);
    const envelope = await inspectTrustedRepositorySource(
      scope,
      mapping(directory, snapshot),
    );
    assertEquals(envelope.entries.map((entry) => entry.path), [
      "main.js",
      "package.json",
    ]);
    assertEquals(envelope.source.skipped.count, 2048 + 4);
    assertEquals(
      envelope.source.skipped.entries.map(({ path, reason }) =>
        `${reason}:${path}`
      )
        .sort(),
      ["submodule:vendor", "symlink:link.js", "too_large:nested/package.json"],
    );
    const observed = deriveRepositoryInspectionConfig(
      baseline,
      envelope,
    );
    assert(
      observed.checkPolicy.checks.some((check) =>
        check.template === "node.syntax.v1" && check.paths[0] === "main.js"
      ),
    );
    assertEquals(
      observed.checkPolicy.checks.find((check) =>
        check.id === "manifest.unreadable"
      ),
      {
        id: "manifest.unreadable",
        template: "unsupported.v1",
        tool: null,
        paths: ["nested/package.json"],
        required: true,
        count: 1,
      },
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

async function sourceFixture(
  files: Record<string, string>,
  mutation: {
    envelope?: (value: RepositoryInspectionSourceEnvelope) => void;
    transport?: (value: Uint8Array) => void;
    chunk?: (value: RepositoryInspectionSourceChunk) => void;
    chunkBytes?: number;
    config?: (
      value: ReturnType<typeof deriveRepositoryInspectionConfig>,
    ) => void;
  } = {},
) {
  const entries = await Promise.all(
    Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(
      async ([path, content]) => ({
        path,
        mode: "100644" as const,
        sha256: await sha256Hex(content),
        contentBase64: encode(encoder.encode(content)),
      }),
    ),
  );
  const envelope: RepositoryInspectionSourceEnvelope = {
    ...scope,
    source: {
      mappingRevision: "package-scope-regression-1",
      mappingDigest: "a".repeat(64),
      baseSha: "b".repeat(40),
      skipped: { count: 0, entries: [] },
      manifestDigest: await sha256Hex(
        canonicalJson(
          entries.map((entry) => ({
            path: entry.path,
            mode: entry.mode,
            sha256: entry.sha256,
            size: atob(entry.contentBase64).length,
          })),
        ),
      ),
    },
    entries,
  };
  mutation.envelope?.(envelope);
  RepositoryInspectionSourceEnvelopeSchema.parse(envelope);
  const config = deriveRepositoryInspectionConfig(baseline, envelope);
  mutation.config?.(config);
  const input: RepositoryInspectionJobInput = RepositoryInspectionJobInputSchema
    .parse({
      ...scope,
      inspectionId: "00000000-0000-4000-8000-000000000004",
      jobId: "00000000-0000-4000-8000-000000000005",
      baseline: {
        profileId: "00000000-0000-4000-8000-000000000006",
        revision: 1,
        digest: "c".repeat(64),
        repositoryVersion: 1,
        defaultBranch: "main",
      },
      profile: {
        id: "00000000-0000-4000-8000-000000000007",
        revision: 2,
        config,
        digest: await sha256Hex(canonicalJson(config)),
      },
      source: await repositoryInspectionSourceMetadata(envelope),
    });
  const authority = {
    workerHostId: "00000000-0000-4000-8000-000000000008",
    workerSessionId: "00000000-0000-4000-8000-000000000009",
    workerSessionGeneration: "1",
  };
  const assignment = {
    jobId: input.jobId,
    input,
    attemptId: "00000000-0000-4000-8000-000000000010",
    leaseToken: "fixture-lease",
    fence: "1",
    action: "repository.inspect",
  } as unknown as JobAssignment;
  const receipt: RepositoryInspectionReceipt = RepositoryInspectionReceiptSchema
    .parse({
      ...scope,
      ...authority,
      inspectionId: input.inspectionId,
      jobId: input.jobId,
      attemptId: assignment.attemptId,
      fence: "1",
      source: input.source,
      inputDigest: await sha256Hex(canonicalJson(input)),
      expiresAt: new Date(Date.now() + LIMITS.durationMs).toISOString(),
    });
  const bytes = encoder.encode(canonicalJson(envelope));
  mutation.transport?.(bytes);
  if (mutation.transport) {
    RepositoryInspectionSourceEnvelopeSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
  }
  const chunks = new Map<number, RepositoryInspectionSourceChunk>();
  const chunkBytes = mutation.chunkBytes ?? LIMITS.chunkBytes;
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    const slice = bytes.subarray(offset, offset + chunkBytes);
    const chunk: RepositoryInspectionSourceChunk = {
      receipt: structuredClone(receipt),
      offset,
      totalBytes: bytes.length,
      chunkDigest: await inspectionDigest(slice),
      bytesBase64: encode(slice),
      done: offset + slice.length === bytes.length,
    };
    mutation.chunk?.(chunk);
    chunks.set(offset, RepositoryInspectionSourceChunkSchema.parse(chunk));
  }
  const client = new WorkerApiClient({
    baseUrl: "https://fixture.invalid",
    credential: "fixture-credential",
    fetcher: (url) => {
      const query = new URL(String(url)).searchParams;
      return Promise.resolve(
        Response.json(chunks.get(Number(query.get("offset"))), {
          headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        }),
      );
    },
  });
  return { options: { client, assignment, authority }, envelope };
}

async function load(directory: string, files: Record<string, string>) {
  const { options, envelope } = await sourceFixture(files);
  const loaded = await loadRepositoryInspectionSource({
    ...options,
    directory,
    signal: new AbortController().signal,
  });
  return { loaded, envelope };
}

const sourceRejections: [
  string,
  NonNullable<Parameters<typeof sourceFixture>[1]>,
][] = [
  [
    "source chunk content disagrees with its digest",
    {
      chunk: (chunk: RepositoryInspectionSourceChunk) => {
        const bytes = Uint8Array.from(
          atob(chunk.bytesBase64),
          (character) => character.charCodeAt(0),
        );
        bytes[0] ^= 1;
        chunk.bytesBase64 = encode(bytes);
      },
    },
  ],
  [
    "source transfer skips the requested offset",
    {
      chunk: (chunk: RepositoryInspectionSourceChunk) => {
        chunk.offset += 1;
      },
    },
  ],
  [
    "source receipt changes between individually valid chunks",
    {
      chunkBytes: 128,
      chunk: (chunk: RepositoryInspectionSourceChunk) => {
        if (chunk.offset > 0) {
          chunk.receipt.expiresAt = new Date(
            Date.parse(chunk.receipt.expiresAt) + 1000,
          ).toISOString();
        }
      },
    },
  ],
  [
    "source envelope disagrees with its pin despite valid chunk digests",
    {
      transport: (bytes: Uint8Array) => {
        const text = new TextDecoder().decode(bytes);
        bytes.set(
          encoder.encode(text.replace('"mode":"100644"', '"mode":"100755"')),
        );
      },
    },
  ],
  [
    "source file content disagrees with its hash despite valid transport",
    {
      envelope: (envelope: RepositoryInspectionSourceEnvelope) => {
        const entry = envelope.entries.find((file) =>
          file.path === "check.js"
        )!;
        // Equal decoded length preserves the independently pinned manifest;
        // only this file's content-to-hash integrity becomes invalid.
        entry.contentBase64 = encode(encoder.encode("const other = 1;\n"));
      },
    },
  ],
  [
    "source manifest disagrees with intact files despite valid transport",
    {
      envelope: (envelope: RepositoryInspectionSourceEnvelope) => {
        const digest = envelope.source.manifestDigest;
        envelope.source.manifestDigest = `${digest[0] === "0" ? "1" : "0"}${
          digest.slice(1)
        }`;
      },
    },
  ],
];

for (const [name, mutation] of sourceRejections) {
  test(`${name} is rejected without admitting private source`, async () => {
    const host = await makeTempDir({
      prefix: "inspection-source-rejection-",
    });
    try {
      await mkdir(`${host}/sibling`);
      await writeFile(`${host}/sibling/keep.js`, "const keep = 1;\n");
      await writeFile(`${host}/package.json`, '{"type":"module"}\n');
      const { options } = await sourceFixture({
        "deno.json": '{"tasks":{"syntax":"node --check check.js"}}',
        "check.js": "const valid = 1;\n",
      }, mutation);
      await assertRejects(() =>
        loadRepositoryInspectionSource({
          ...options,
          directory: `${host}/inspection`,
          signal: new AbortController().signal,
        })
      );
      assert(
        isNotFound(await assertRejects(() => lstat(`${host}/inspection`))),
      );
      assertEquals(
        await readFile(`${host}/sibling/keep.js`, "utf8"),
        "const keep = 1;\n",
      );
      assertEquals(
        await readFile(`${host}/package.json`, "utf8"),
        '{"type":"module"}\n',
      );
    } finally {
      await removeRepositoryInspectionDirectory(host);
    }
  });
}

test("a stored profile with a deno.check.v1 check is refused as retired, in words the owner can act on", async () => {
  const host = await makeTempDir({ prefix: "inspection-retired-deno-" });
  try {
    const { options } = await sourceFixture({
      "package.json": '{"scripts":{"syntax":"node --check check.js"}}',
      "check.js": "const valid = 1;\n",
    }, {
      config: (config) => {
        config.checkPolicy.tools.push({ tool: "deno", required: true });
        config.checkPolicy.checks.push({
          id: "manifest.0.check.9",
          template: "deno.check.v1",
          tool: "deno",
          paths: ["check.js"],
          required: true,
        });
      },
    });
    const refusal = await assertRejects(() =>
      loadRepositoryInspectionSource({
        ...options,
        directory: `${host}/inspection`,
        signal: new AbortController().signal,
      })
    );
    assertEquals(repositoryInspectionFault(refusal), {
      code: "INSPECTION_TEMPLATE_RETIRED",
      detail:
        "This repository's saved checks include a Deno check, which Bakery no longer runs. Inspect the repository again to clear it.",
    });
    assert(isNotFound(await assertRejects(() => lstat(`${host}/inspection`))));
    assertEquals(
      repositoryInspectionFault(new Error("INSPECTION_FILE_INVALID")).code,
      "INSPECTION_EXECUTION_FAILED",
    );
  } finally {
    await removeRepositoryInspectionDirectory(host);
  }
});

test("materialization path collision removes partial source and neutral package without removing siblings", async () => {
  const host = await makeTempDir({
    prefix: "inspection-partial-materialization-",
  });
  try {
    await mkdir(`${host}/sibling`);
    await writeFile(`${host}/sibling/keep.js`, "const keep = 1;\n");
    await writeFile(`${host}/package.json`, '{"type":"module"}\n');
    // All transport/file/manifest identities are intact. Lexical order writes
    // check.js before trying to create that same path as a nested directory.
    const { options } = await sourceFixture({
      "check.js": "const valid = 1;\n",
      "check.js/nested.js": "const nested = 1;\n",
      "deno.json": '{"tasks":{"syntax":"node --check check.js"}}',
    });
    const collision = await assertRejects(() =>
      loadRepositoryInspectionSource({
        ...options,
        directory: `${host}/inspection`,
        signal: new AbortController().signal,
      })
    );
    assert(isAlreadyExists(collision));
    assert(isNotFound(await assertRejects(() => lstat(`${host}/inspection`))));
    assertEquals(
      await readFile(`${host}/sibling/keep.js`, "utf8"),
      "const keep = 1;\n",
    );
    assertEquals(
      await readFile(`${host}/package.json`, "utf8"),
      '{"type":"module"}\n',
    );
  } finally {
    await removeRepositoryInspectionDirectory(host);
  }
});

function syntax(sourceDirectory: string): number | null {
  return spawnSync("node", ["--check", "check.js"], {
    cwd: sourceDirectory,
    env: { PATH: process.env.PATH ?? "" },
    stdio: "ignore",
  }).status;
}

test("materialized Node syntax cannot inherit a hostile host package type", async () => {
  const host = await makeTempDir({ prefix: "inspection-host-package-" });
  try {
    await writeFile(`${host}/package.json`, '{"type":"module"}\n');
    const files = {
      "deno.json": '{"tasks":{"syntax":"node --check check.js"}}',
      "check.js": "const await = 1;\n",
    };
    const hostile = await load(`${host}/owned-hostile`, files);
    const hostileExit = await syntax(hostile.loaded.sourceDirectory);
    await writeFile(`${host}/package.json`, "{}\n");
    const neutral = await load(`${host}/owned-neutral`, files);
    assertEquals(hostileExit, 0);
    assertEquals(await syntax(neutral.loaded.sourceDirectory), 0);
    for (const { loaded, envelope } of [hostile, neutral]) {
      for (const entry of envelope.entries) {
        assertEquals(
          await sha256Hex(
            await readFile(`${loaded.sourceDirectory}/${entry.path}`, "utf8"),
          ),
          entry.sha256,
        );
      }
      assert(
        isNotFound(
          await assertRejects(() =>
            stat(`${loaded.sourceDirectory}/package.json`)
          ),
        ),
      );
    }
    await removeRepositoryInspectionDirectory(`${host}/owned-hostile`);
    await removeRepositoryInspectionDirectory(`${host}/owned-neutral`);
    assertEquals(await readFile(`${host}/package.json`, "utf8"), "{}\n");
  } finally {
    await removeRepositoryInspectionDirectory(host);
  }
});

test("owned neutral scope preserves repository root and nearest nested package types", async () => {
  const host = await makeTempDir({
    prefix: "inspection-repository-package-",
  });
  try {
    await writeFile(`${host}/package.json`, '{"type":"commonjs"}\n');
    for (
      const [name, files, path, expected] of [
        [
          "module",
          {
            "package.json": '{"type":"module"}\n',
            "check.js": "const await = 1;\n",
          },
          "",
          1,
        ],
        [
          "commonjs",
          {
            "package.json": '{"type":"commonjs"}\n',
            "check.js": "const await = 1;\n",
          },
          "",
          0,
        ],
        [
          "nested",
          {
            "package.json": '{"type":"module"}\n',
            "nested/package.json": '{"type":"commonjs"}\n',
            "nested/check.js": "const await = 1;\n",
          },
          "/nested",
          0,
        ],
      ] as const
    ) {
      const { loaded, envelope } = await load(`${host}/owned-${name}`, files);
      assertEquals(await syntax(`${loaded.sourceDirectory}${path}`), expected);
      for (const entry of envelope.entries) {
        assertEquals(
          await readFile(`${loaded.sourceDirectory}/${entry.path}`, "utf8"),
          files[entry.path as keyof typeof files],
        );
      }
      await removeRepositoryInspectionDirectory(`${host}/owned-${name}`);
    }
  } finally {
    await removeRepositoryInspectionDirectory(host);
  }
});

test("registry files past the read limit are passed on unread", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory(
    "inspection-registry-overflow-",
  );
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const npmrc = await object(
      directory,
      "blob",
      encoder.encode("registry=https://registry.npmjs.org/\n"),
    );
    const subtree = await object(
      directory,
      "tree",
      joinEntries([treeEntry(".npmrc", npmrc)]),
    );
    const root = await object(
      directory,
      "tree",
      joinEntries(
        Array.from(
          { length: 33 },
          (_, index) =>
            modeEntry("40000", `d${String(index).padStart(2, "0")}`, subtree),
        ),
      ),
    );
    const snapshot = await object(directory, "commit", commit(root));
    await ownerOnlyWritable(directory);
    const registryFiles: { path: string; text: string | null }[] = [];
    await inspectTrustedRepositorySource(
      scope,
      mapping(directory, snapshot),
      undefined,
      "full",
      registryFiles,
    );
    assertEquals(registryFiles.length, 33);
    assertEquals(registryFiles.filter((file) => file.text === null).length, 1);
    assertEquals(detectCheckHostDefaults(registryFiles).readable, false);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("the root lock file picks the tool of the default preview command", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory(
    "inspection-preview-command-",
  );
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const manifest = await object(
      directory,
      "blob",
      encoder.encode('{"scripts":{"dev":"vite"}}'),
    );
    const lock = await object(directory, "blob", encoder.encode("lock\n"));
    const subtree = await object(
      directory,
      "tree",
      joinEntries([treeEntry("yarn.lock", lock)]),
    );
    const root = await object(
      directory,
      "tree",
      joinEntries([
        treeEntry("package.json", manifest),
        treeEntry("pnpm-lock.yaml", lock),
        modeEntry("40000", "web", subtree),
      ]),
    );
    const snapshot = await object(directory, "commit", commit(root));
    await ownerOnlyWritable(directory);
    const registryFiles: { path: string; text: string | null }[] = [];
    const envelope = await inspectTrustedRepositorySource(
      scope,
      mapping(directory, snapshot),
      undefined,
      "full",
      registryFiles,
    );
    assertEquals(
      detectPreviewCommandDefault(sourcePackageFiles({
        entries: envelope.entries,
        skipped: envelope.source.skipped.entries,
      }, registryFiles)),
      { command: "pnpm dev", source: "package.json", readable: true },
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("an oversized package file is named and blocks even after eight other skipped entries", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory(
    "inspection-skipped-manifest-",
  );
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const target = await object(directory, "blob", encoder.encode("main.js"));
    const huge = await object(
      directory,
      "blob",
      new Uint8Array(LIMITS.fileBytes + 1),
    );
    const root = await object(
      directory,
      "tree",
      joinEntries([
        ...Array.from(
          { length: 10 },
          (_, index) => modeEntry("120000", `link-${index}.js`, target),
        ),
        treeEntry("package.json", huge),
      ]),
    );
    const snapshot = await object(directory, "commit", commit(root));
    await ownerOnlyWritable(directory);
    const envelope = await inspectTrustedRepositorySource(
      scope,
      mapping(directory, snapshot),
    );
    assertEquals(envelope.source.skipped.count, 11);
    assertEquals(envelope.source.skipped.entries.length, 8);
    assert(
      envelope.source.skipped.entries.some((entry) =>
        entry.path === "package.json" && entry.reason === "too_large"
      ),
    );
    const observed = deriveRepositoryInspectionConfig(baseline, envelope);
    assertEquals(
      observed.checkPolicy.checks.filter((check) => check.required)
        .map((check) => check.id),
      ["source.integrity", "tool.git", "manifest.unreadable"],
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("a package file a snapshot fetch left out for its size reads as too large, and a full repository missing it is still refused", needsProvableAncestors, async () => {
  const directory = await bareRepositoryDirectory(
    "inspection-snapshot-left-out-",
  );
  try {
    await git(directory, ["init", "--bare", "--object-format=sha1"]);
    const leftOut = await git(
      directory,
      ["hash-object", "-t", "blob", "--stdin"],
      new Uint8Array(LIMITS.fileBytes + 1),
    );
    const root = await object(
      directory,
      "tree",
      joinEntries([treeEntry("package.json", leftOut)]),
    );
    const snapshot = await object(directory, "commit", commit(root));
    await ownerOnlyWritable(directory);
    await assertRejects(
      () => inspectTrustedRepositorySource(scope, mapping(directory, snapshot)),
      RepositoryInspectionError,
    );
    await writeFile(`${directory}/shallow`, `${snapshot}\n`);
    await ownerOnlyWritable(directory);
    const envelope = await inspectTrustedRepositorySource(
      scope,
      mapping(directory, snapshot),
      undefined,
      "snapshot",
    );
    assert(
      envelope.source.skipped.entries.some((entry) =>
        entry.path === "package.json" && entry.reason === "too_large"
      ),
    );
    const observed = deriveRepositoryInspectionConfig(baseline, envelope);
    assert(
      observed.checkPolicy.checks.some((check) =>
        check.id === "manifest.unreadable" && check.required
      ),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});
