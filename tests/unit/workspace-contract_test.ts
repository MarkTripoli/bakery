import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  conflictingWriters,
  effectiveWorkspaceAccess,
  FilesManifestSchema,
  filesWorkspaceRevision,
  judgeCapture,
  WorkspaceCaptureSchema,
  WorkspaceDeclarationSchema,
} from "../../packages/contracts/src/workspace-contract.ts";

const entry = (path: string, seed: string) => ({
  path,
  fileVersionId: crypto.randomUUID(),
  sha256: seed.repeat(64).slice(0, 64),
});

test("a workspace declaration names an alias and an access, nothing else (#438)", () => {
  assert(
    WorkspaceDeclarationSchema.safeParse({ name: "footage", access: "write" })
      .success,
  );
  for (
    const bad of [
      { name: "Footage", access: "write" },
      { name: "raw-footage", access: "write" },
      { name: "footage", access: "append" },
      { name: "footage", access: "read", kind: "git" },
      { access: "read" },
    ]
  ) assert(!WorkspaceDeclarationSchema.safeParse(bad).success, String(bad));
});

test("a files revision is the digest of its manifest and ignores entry order (#438)", async () => {
  const a = entry("cuts/a.mov", "a");
  const b = entry("notes/b.md", "b");
  const forward = await filesWorkspaceRevision({ entries: [a, b] });
  const backward = await filesWorkspaceRevision({ entries: [b, a] });
  assertEquals(forward, backward);
  assert(/^files:sha256:[0-9a-f]{64}$/.test(forward));
  assert(
    forward !==
      await filesWorkspaceRevision({
        entries: [a, { ...b, sha256: "c".repeat(64) }],
      }),
  );
});

test("a manifest refuses unsafe or repeated paths (#438)", () => {
  for (
    const path of ["/abs", "a//b", "../up", "a/./b", "a\u0001b", "", "a/"]
  ) {
    assert(
      !FilesManifestSchema.safeParse({ entries: [entry(path, "a")] }).success,
      path,
    );
  }
  assert(
    !FilesManifestSchema.safeParse({
      entries: [entry("a.txt", "a"), entry("a.txt", "b")],
    }).success,
  );
  for (
    const path of ["a/b c.txt", ".hidden", "Aufnahmen/Szene – 1 (final).mov"]
  ) {
    assert(
      FilesManifestSchema.safeParse({ entries: [entry(path, "a")] }).success,
      path,
    );
  }
});

test("a manifest refuses two paths that differ only in letter case (#438)", () => {
  assert(
    !FilesManifestSchema.safeParse({
      entries: [entry("Docs/A.txt", "a"), entry("docs/a.txt", "b")],
    }).success,
  );
  assert(
    FilesManifestSchema.safeParse({
      entries: [entry("docs/a.txt", "a"), entry("docs/b.txt", "b")],
    }).success,
  );
});

test("a capture must start at the head, change it, and come from a writer (#438)", () => {
  assert(
    WorkspaceCaptureSchema.safeParse({
      workspace: "footage",
      baseRevision: "r1",
      revision: "r2",
    }).success,
  );
  assertEquals(
    judgeCapture("r1", { baseRevision: "r1", revision: "r2" }, "write"),
    { ok: true, head: "r2" },
  );
  assertEquals(
    judgeCapture("r2", { baseRevision: "r1", revision: "r3" }, "write"),
    { ok: false, code: "WORKSPACE_BASE_STALE" },
  );
  assertEquals(
    judgeCapture("r1", { baseRevision: "r1", revision: "r1" }, "write"),
    { ok: false, code: "WORKSPACE_REVISION_UNCHANGED" },
  );
  assertEquals(
    judgeCapture("r1", { baseRevision: "r1", revision: "r2" }, "read"),
    { ok: false, code: "WORKSPACE_READ_ONLY" },
  );
});

test("a reviewer always gets a read-only mount (#438)", () => {
  assertEquals(effectiveWorkspaceAccess("reviewer", "write"), "read");
  assertEquals(effectiveWorkspaceAccess("writer", "write"), "write");
  assertEquals(effectiveWorkspaceAccess("agent", "read"), "read");
});

test("two concurrent writers of one workspace conflict, readers and other workspaces do not (#438)", () => {
  const use = (step: string, name: string, access: "read" | "write") => ({
    step,
    workspace: { name, access },
  });
  assertEquals(
    [...conflictingWriters([
      use("cut", "footage", "write"),
      use("grade", "footage", "write"),
      use("review", "footage", "read"),
      use("score", "audio", "write"),
    ])],
    [["footage", ["cut", "grade"]]],
  );
  assertEquals(
    conflictingWriters([
      use("cut", "footage", "write"),
      use("r", "footage", "read"),
    ])
      .size,
    0,
  );
});
