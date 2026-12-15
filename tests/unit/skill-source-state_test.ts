import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  EMPTY_SOURCE_FORM,
  folderRefused,
  httpsAddress,
  importedName,
  importFailureKind,
  SOURCE_TEXT_LIMIT,
  sourceProblems,
} from "../../apps/web/src/pages/library/skill-source-state.ts";

test("only a plain https address is accepted", () => {
  assertEquals(
    httpsAddress("https://example.test/org/repo")?.host,
    "example.test",
  );
  for (
    const refused of [
      "http://example.test/repo",
      "https://example.test:8443/repo",
      "https://person@example.test/repo",
      "https://example.test/repo?ref=main",
      "git@example.test:org/repo.git",
    ]
  ) assertEquals(httpsAddress(refused), null, refused);
});

test("a new repository needs its address, name, licence and revision", () => {
  assertEquals(sourceProblems(EMPTY_SOURCE_FORM, false, false), {
    address: "address",
    name: "name",
    licence: "licence",
    revision: "revision",
  });
});

test("a saved source needs only the choice and a revision", () => {
  assertEquals(sourceProblems(EMPTY_SOURCE_FORM, true, false), {
    sourceId: "choose",
    revision: "revision",
  });
  assertEquals(
    sourceProblems(
      { ...EMPTY_SOURCE_FORM, sourceId: "a", revision: "v1" },
      true,
      false,
    ),
    {},
  );
});

test("a skill is named after the last folder, as the server names it", () => {
  assertEquals(importedName("/skills/release-notes/"), "release-notes");
  assertEquals(importedName("  "), "imported-skill");
});

test("each server code has its own words and unknown ones do not guess", () => {
  assertEquals(
    importFailureKind("SOURCE_INVALID", "skills/a", "main", false),
    "invalid",
  );
  assertEquals(
    importFailureKind("SOURCE_INVALID", "", "main", false),
    "invalidAtTop",
  );
  assertEquals(
    importFailureKind("SOURCE_TIMEOUT", "", "main", false),
    "timeout",
  );
  assertEquals(
    importFailureKind("SOURCE_HOST_NOT_FOUND", "", "main", false),
    "hostNotFound",
  );
  assertEquals(
    importFailureKind("SOURCE_REVISION_NOT_FOUND", "", "main", false),
    "missingRevision",
  );
  assertEquals(importFailureKind("INTERNAL", "", "main", false), "other");
  assertEquals(importFailureKind(null, "", "main", false), "other");
});

test("a short commit hash that was not found asks for all of it", () => {
  const kind = (revision: string) =>
    importFailureKind("SOURCE_REVISION_NOT_FOUND", "", revision, false);
  assertEquals(kind("e4bb5d9"), "shortCommit");
  assertEquals(kind("E4BB5D9"), "shortCommit");
  assertEquals(kind("release-9"), "missingRevision");
  assertEquals(kind("v2.1.0"), "missingRevision");
  assertEquals(kind("a".repeat(40)), "missingRevision");
});

test("a web address archive needs no revision and has its own words", () => {
  assertEquals(
    sourceProblems(
      {
        ...EMPTY_SOURCE_FORM,
        address: "https://example.test/skills.tar.gz",
        name: "Archive",
        licence: "MIT",
      },
      false,
      true,
    ),
    {},
  );
  assertEquals(
    importFailureKind("SOURCE_INVALID", "", "", true),
    "invalidArchiveAtTop",
  );
  assertEquals(
    importFailureKind("SOURCE_INVALID", "skills/a", "", true),
    "invalidArchive",
  );
  assertEquals(
    importFailureKind("SOURCE_UNAVAILABLE", "", "", true),
    "unavailableArchive",
  );
  assertEquals(importFailureKind("SOURCE_TIMEOUT", "", "", true), "timeout");
});

const filled = {
  ...EMPTY_SOURCE_FORM,
  address: "https://example.test/org/repo",
  name: "Team skills",
  licence: "MIT",
  revision: "main",
};

test("a name over the limit is named before anything is sent", () => {
  assertEquals(
    sourceProblems(
      { ...filled, name: "a".repeat(SOURCE_TEXT_LIMIT + 1) },
      false,
      false,
    ),
    { name: "nameLong" },
  );
  assertEquals(
    sourceProblems(
      { ...filled, name: "a".repeat(SOURCE_TEXT_LIMIT) },
      false,
      false,
    ),
    {},
  );
});

test("a hidden character in the name has its own problem, not an empty name", () => {
  assertEquals(
    sourceProblems({ ...filled, name: "Team\u0000skills" }, false, false),
    { name: "nameCharacter" },
  );
});

test("a licence over the limit is named", () => {
  assertEquals(
    sourceProblems(
      { ...filled, licence: "m".repeat(SOURCE_TEXT_LIMIT + 1) },
      false,
      false,
    ),
    { licence: "licenceLong" },
  );
});

test("a folder that climbs out of the repository is named", () => {
  for (const folder of ["../../../etc", "skills/../..", "./x", "a\u0007b"]) {
    assertEquals(sourceProblems({ ...filled, folder }, false, false), {
      folder: "folder",
    }, folder);
  }
  assertEquals(
    sourceProblems({ ...filled, folder: "skills/review" }, false, false),
    {},
  );
});

test("only a malformed request about the folder is called a folder problem", () => {
  assertEquals(
    folderRefused("MALFORMED_REQUEST", [{ path: ["path"] }]),
    true,
  );
  assertEquals(folderRefused("MALFORMED_REQUEST", [{ path: "/path" }]), true);
  assertEquals(
    folderRefused("MALFORMED_REQUEST", [{ path: ["revision"] }]),
    false,
  );
  assertEquals(folderRefused("MALFORMED_REQUEST", undefined), false);
  assertEquals(folderRefused("VALIDATION_FAILED", [{ path: ["path"] }]), false);
});
