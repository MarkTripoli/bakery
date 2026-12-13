import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  LISTED_ARTIFACT_TYPES,
  listedArtifactType,
} from "../../apps/server/src/modules/knowledge/reads.ts";

const contractTypes = contractSchemas.Artifact.shape.artifactType.options;
const filterTypes = contractSchemas.ArtifactQuery.shape.artifactType.unwrap()
  .options;

test("the listed artifact types are exactly the contract's enum", () => {
  assertEquals([...LISTED_ARTIFACT_TYPES], [...contractTypes]);
});

test("every artifact type the contract lists is returned as stored", () => {
  for (const type of contractTypes) {
    assertEquals(listedArtifactType(type), type);
  }
});

test("a run's decisions ledger keeps its own type", () => {
  assertEquals(listedArtifactType("bakery-decisions"), "bakery-decisions");
});

test("the list filter accepts every type a listed artifact can carry", () => {
  assertEquals([...filterTypes].sort(), [...contractTypes].sort());
});

test("an artifact stored with a type the contract does not list reads as other", () => {
  assertEquals(listedArtifactType("bakery-plan"), "other");
  assertEquals(listedArtifactType("document"), "other");
});
