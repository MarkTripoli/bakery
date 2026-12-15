import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import contracts from "../../packages/contracts/generated/contracts.json" with {
  type: "json",
};
import { SkillCreatePersistenceSchema } from "../../apps/server/src/modules/catalog/persistence.ts";
import {
  skillLinkWellFormed,
  skillReadNotFound,
} from "../../apps/web/src/pages/library/skill-read-failure.ts";

type JsonSchema = Record<string, unknown> & {
  properties?: Record<string, Record<string, unknown>>;
};

function generatedSchema(name: string): JsonSchema {
  const schemas = (contracts as unknown as {
    openapi: { components: { schemas: Record<string, JsonSchema> } };
  }).openapi.components.schemas;
  const schema = schemas[name];
  if (schema === undefined) throw new Error(`NO_SCHEMA:${name}`);
  return schema;
}

test("a skill name made only of spaces is refused on create and on rename", () => {
  const create = { slug: "qa-ws-1", name: "    " };
  assert(!contractSchemas.SkillCreate.safeParse(create).success);
  assert(!SkillCreatePersistenceSchema.safeParse(create).success);
  assert(
    contractSchemas.SkillCreate.safeParse({ ...create, name: "QA" }).success,
  );
  assert(!contractSchemas.DefinitionUpdate.safeParse({ name: " \t " }).success);
  assert(
    contractSchemas.DefinitionUpdate.safeParse({ name: "Renamed" }).success,
  );
});

function valueLimits(name: string): Record<string, unknown> {
  const { description: _description, ...limits } =
    generatedSchema(name).properties?.value ?? {};
  return limits;
}

test("a secret rotation value has the same limits as a secret create value", () => {
  assertEquals(valueLimits("SecretRotation"), valueLimits("SecretCreate"));
  assertEquals(valueLimits("SecretRotation")["x-utf8-max-bytes"], 4096);
  const rotation = { applicationId: crypto.randomUUID() };
  assert(
    contractSchemas.SecretRotation.safeParse({
      ...rotation,
      value: "x".repeat(4096),
    })
      .success,
  );
  for (
    const value of ["x".repeat(4097), "é".repeat(2049), "x".repeat(100_000)]
  ) {
    assert(
      !contractSchemas.SecretRotation.safeParse({ ...rotation, value }).success,
    );
  }
});

test("a malformed skill link reads as not found, and a network failure does not", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const problem = (status: number) => ({
    kind: "problem" as const,
    problem: { status, code: "VALIDATION_FAILED" },
  });
  assertEquals(skillLinkWellFormed("bad"), false);
  assertEquals(skillLinkWellFormed(id), true);
  assert(skillReadNotFound("bad", { kind: "network" }));
  assert(skillReadNotFound("bad", null));
  assert(skillReadNotFound(id, problem(404)));
  assert(skillReadNotFound(id, problem(400)));
  assert(skillReadNotFound(id, problem(422)));
  assert(!skillReadNotFound(id, problem(500)));
  assert(!skillReadNotFound(id, { kind: "network" }));
});
