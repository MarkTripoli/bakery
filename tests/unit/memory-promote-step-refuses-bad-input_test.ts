import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { createMemoryPromoteStepRunner } from "../../apps/server/src/modules/knowledge/memory-promote-step.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";

const untouchable = new Proxy({}, {
  get() {
    throw new Error("a bad input must be refused before the database is used");
  },
}) as PgDatabase;

const request = (input: unknown) => ({
  organizationId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  taskId: crypto.randomUUID(),
  repositoryId: null,
  requestedBy: crypto.randomUUID(),
  traceId: "trace",
  stepKey: "team.dev@1.promote",
  iteration: 0,
  action: "memory.promote",
  input,
});

for (
  const [name, input] of [
    ["no artifact", { sourceRevision: "abc", seat: "team.dev" }],
    ["an artifact that is not a reference", {
      artifact: { artifactId: "not-a-uuid" },
      sourceRevision: "abc",
      seat: "team.dev",
    }],
    ["a blank source revision", {
      artifact: {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: "a".repeat(64),
      },
      sourceRevision: "",
      seat: "team.dev",
    }],
    ["a seat that is not text", {
      artifact: {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: "a".repeat(64),
      },
      sourceRevision: "abc",
      seat: 7,
    }],
    ["no input at all", null],
  ] as const
) {
  test(`memory.promote refuses ${name} by the contract, before any read`, async () => {
    const runner = createMemoryPromoteStepRunner({ database: untouchable });
    const result = await runner.run(
      request(input) as Parameters<typeof runner.run>[0],
    );
    assertEquals(result.kind, "failed");
    assertEquals(
      result.kind === "failed" ? result.code : undefined,
      "MEMORY_INPUT_INVALID",
    );
  });
}

test("memory.promote lets a contract-valid input through to the database", async () => {
  const runner = createMemoryPromoteStepRunner({ database: untouchable });
  await assertRejects(
    () =>
      runner.run(
        request({
          artifact: {
            artifactId: crypto.randomUUID(),
            versionId: crypto.randomUUID(),
            sha256: "a".repeat(64),
          },
          sourceRevision: "abc",
          seat: "team.dev",
        }) as Parameters<typeof runner.run>[0],
      ),
    Error,
    "a bad input must be refused before the database is used",
  );
});
