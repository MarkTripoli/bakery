import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  prEvidenceDirectory,
  prEvidenceStillUrl,
  stillsEvidenceSection,
} from "../../apps/server/src/modules/delivery/pr-evidence-stills.ts";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const EVIDENCE = "fedcba9876543210fedcba9876543210fedcba98";
const input = {
  owner: "MarkTripoli",
  repository: "bakery",
  pullRequestNumber: 2100,
  headSha: HEAD,
  evidenceCommitSha: EVIDENCE,
  stills: [
    { file: "task-phone-dark.png" },
    { file: "task-desktop-dark.png" },
    { file: "task-phone-light.png" },
    { file: "task-desktop-light.png" },
  ],
} as const;

test("the stills live under pr-<number>/<short head sha>", () => {
  assertEquals(prEvidenceDirectory(2100, HEAD), "pr-2100/0123456");
});

test("each still links to a raw URL pinned to the pr-evidence commit", () => {
  assertEquals(
    prEvidenceStillUrl(input, "task-desktop-light.png"),
    `https://raw.githubusercontent.com/MarkTripoli/bakery/${EVIDENCE}/pr-2100/0123456/task-desktop-light.png`,
  );
});

test("the section names the head, orders desktop first and shows four stills", () => {
  const section = stillsEvidenceSection(input);
  assert(section.startsWith(`Stills at ${HEAD}`));
  const lines = section.split("\n").filter((line) => line.startsWith("- "));
  assertEquals(lines.length, 4);
  assert(lines[0]!.startsWith("- Desktop 1440x900, light"));
  assert(lines[1]!.startsWith("- Desktop 1440x900, dark"));
  assert(lines[2]!.startsWith("- Phone 390x844, light"));
  assert(lines[3]!.startsWith("- Phone 390x844, dark"));
  assert(lines.every((line) => line.includes(EVIDENCE)));
  assert(!section.includes("main"));
});

test("no stills means no section", () => {
  assertEquals(stillsEvidenceSection({ ...input, stills: [] }), "");
});

test("a bad sha, repository or file name is refused", () => {
  for (
    const bad of [
      { ...input, headSha: "abc" },
      { ...input, evidenceCommitSha: "main" },
      { ...input, owner: "a/b" },
      { ...input, pullRequestNumber: 0 },
      { ...input, stills: [{ file: "../x-desktop-light.png" }] },
    ]
  ) {
    let refused = false;
    try {
      stillsEvidenceSection(bad);
    } catch (error) {
      refused = error instanceof RangeError;
    }
    assert(refused);
  }
});
