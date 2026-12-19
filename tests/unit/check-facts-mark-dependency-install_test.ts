import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type CheckFactRow,
  checkFactsOf,
} from "../../apps/server/src/modules/delivery/candidate.ts";
import type { CommandPin } from "../../apps/server/src/modules/delivery/check-pins.ts";

function pin(checkId: string, argv: readonly string[]): CommandPin {
  return {
    checkId,
    argv,
    mode: "require",
    ruleKey: null,
    ambiguous: false,
    subjectDigest: "sha256:" + "0".repeat(64),
  };
}

function row(id: string, checkId: string): CheckFactRow {
  return {
    id,
    check_id: checkId,
    result: "failed",
    reason: "exit_nonzero",
    exit_code: 1,
    output_digest: null,
    evidence_version_id: null,
    head_sha: "a".repeat(40),
  };
}

test("only the check pinned to a dependency install is marked as installing", () => {
  const facts = checkFactsOf(
    [row("r1", "install"), row("r2", "unit"), row("r3", "lint")],
    [
      pin("install", ["corepack", "pnpm", "install", "--frozen-lockfile"]),
      pin("unit", ["pnpm", "test:unit"]),
      pin("lint", ["pnpm", "lint"]),
    ],
  );
  assertEquals(
    facts.map(({ checkId, installsDependencies }) => [
      checkId,
      installsDependencies,
    ]),
    [["install", true], ["unit", false], ["lint", false]],
  );
});

test("a run row with no install pin is never marked as installing", () => {
  const facts = checkFactsOf([row("r1", "unit")], [
    pin("unit", ["pnpm", "test:unit"]),
  ]);
  assertEquals(facts[0]?.installsDependencies, false);
});
