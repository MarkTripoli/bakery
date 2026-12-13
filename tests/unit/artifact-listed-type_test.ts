import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { listedArtifactType } from "../../apps/server/src/modules/knowledge/reads.ts";

test("an artifact stored with a type the contract does not list reads as other", () => {
  assertEquals(listedArtifactType("bakery-decisions"), "other");
  assertEquals(listedArtifactType("bakery-plan"), "other");
});

test("an artifact stored with a listed type keeps it", () => {
  for (const type of ["plan", "check", "patch", "log", "attachment"]) {
    assertEquals(listedArtifactType(type), type);
  }
});
