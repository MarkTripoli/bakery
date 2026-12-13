import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import {
  createArtifactReadHandlers,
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

test("the artifact read returns a stored type the contract does not list as other", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const artifactId = "22222222-2222-4222-8222-222222222222";
  const stored = {
    id: artifactId,
    task_id: "33333333-3333-4333-8333-333333333333",
    artifact_type: "bakery-plan",
    name: "plan.md",
    current_version_id: "44444444-4444-4444-8444-444444444444",
    created_at: new Date("2026-12-13T09:00:00.000Z"),
    updated_at: new Date("2026-12-13T09:00:00.000Z"),
    version: 1,
    pinned_at: null,
    pinned_by: null,
    task_title: "Retry uploads",
  };
  const context = {
    params: { id: artifactId },
    authority: {
      organizationId,
      subject: { principalId: "55555555-5555-4555-8555-555555555555" },
    },
    transaction: {
      query: (sql: string) =>
        Promise.resolve({
          rows: sql.includes("from bakery.artifacts a") ? [stored] : [],
        }),
    },
  } as unknown as ActionContext;
  const read = await createArtifactReadHandlers("secret").getArtifact(context);
  assertEquals(read.artifactType, "other");
  assertEquals(read.id, artifactId);
});
