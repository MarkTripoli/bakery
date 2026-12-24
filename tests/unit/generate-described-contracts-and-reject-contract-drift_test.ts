import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { z } from "zod";
import catalog from "../../docs/technical-design/api-catalog.json" with {
  type: "json",
};
import transport from "../../docs/technical-design/transport-schemas.json" with {
  type: "json",
};
import migration from "../../docs/technical-design/contract-migrations/v1-unreleased-principal-organization-contracts.json" with {
  type: "json",
};
import {
  assertCompatible,
  assertDescribedJsonSchema,
  assertDescribedSchema,
  assertInventoryCoverage,
  assertSafeProjection,
  type CatalogAction,
  findDescriptionDefects,
  findMissingDescriptions,
  generateContracts,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_METADATA_BYTES,
  toJsonSchema,
  workerActionOutputSchema,
} from "../../packages/contracts/src/contracts.ts";
import { ContractQualityError } from "../../packages/contracts/src/exceptions.ts";
import { implementedActions } from "../../packages/contracts/src/implemented-actions.ts";
import { runContractQuality } from "../../packages/lint/src/run-plugin.ts";
import {
  isApprovedCompatibilityMigration,
} from "../../scripts/generate-contracts.ts";
import { readFile } from "node:fs/promises";

function parseStrictJson(source: string): unknown {
  let offset = 0;
  const fail = (message: string): never => {
    throw new Error(`${message} at offset ${offset}`);
  };
  const skipWhitespace = (): void => {
    while (offset < source.length && /\s/.test(source[offset]!)) offset++;
  };
  const parseString = (): string => {
    const start = offset;
    if (source[offset] !== '"') fail("expected JSON string");
    offset++;
    while (offset < source.length) {
      const code = source.charCodeAt(offset);
      if (code === 0x22) {
        offset++;
        return JSON.parse(source.slice(start, offset)) as string;
      }
      if (code === 0x5c) {
        if (offset + 1 >= source.length) fail("unterminated JSON escape");
        offset += 2;
        continue;
      }
      if (code < 0x20) fail("control character in JSON string");
      offset++;
    }
    return fail("unterminated JSON string");
  };
  function parseObject(): null {
    offset++;
    skipWhitespace();
    const keys = new Set<string>();
    if (source[offset] === "}") {
      offset++;
      return null;
    }
    while (true) {
      const key = parseString();
      if (keys.has(key)) fail(`duplicate JSON object key ${key}`);
      keys.add(key);
      skipWhitespace();
      if (source[offset] !== ":") fail("expected JSON object colon");
      offset++;
      parseValue();
      skipWhitespace();
      if (source[offset] === "}") {
        offset++;
        return null;
      }
      if (source[offset] !== ",") fail("expected JSON object comma");
      offset++;
      skipWhitespace();
    }
  }
  function parseArray(): null {
    offset++;
    skipWhitespace();
    if (source[offset] === "]") {
      offset++;
      return null;
    }
    while (true) {
      parseValue();
      skipWhitespace();
      if (source[offset] === "]") {
        offset++;
        return null;
      }
      if (source[offset] !== ",") fail("expected JSON array comma");
      offset++;
      skipWhitespace();
    }
  }
  function parseValue(): unknown {
    skipWhitespace();
    const token = source[offset];
    if (token === "{") return parseObject();
    if (token === "[") return parseArray();
    if (token === '"') return parseString();
    const start = offset;
    while (
      offset < source.length &&
      !/[\s,\]}]/.test(source[offset]!)
    ) offset++;
    if (start === offset) fail("expected JSON value");
    try {
      return JSON.parse(source.slice(start, offset));
    } catch {
      fail("invalid JSON value");
    }
  }
  parseValue();
  skipWhitespace();
  if (offset !== source.length) fail("trailing JSON input");
  return JSON.parse(source) as unknown;
}

const transportSchemaPath = new URL(
  "../../docs/technical-design/transport-schemas.json",
  import.meta.url,
);

test("authored transport schema has no duplicate JSON object keys", async () => {
  const source = parseStrictJson(
    await readFile(transportSchemaPath, "utf8"),
  ) as typeof transport;
  generateContracts(source);
});
test("strict JSON parsing rejects duplicate object keys", () => {
  assertThrows(
    () => parseStrictJson('{"ArtifactQuery":{"a":1},"ArtifactQuery":{"a":2}}'),
    Error,
    "duplicate JSON object key ArtifactQuery",
  );
});

test("ArtifactQuery exposes only implemented scoped filters", () => {
  const schema = generateContracts(transport).schemas.ArtifactQuery;
  const repositoryId = "00000000-0000-4000-8000-000000000001";
  assert(schema.safeParse({}).success);
  assert(
    schema.safeParse({
      repositoryId,
      taskId: repositoryId,
      artifactType: "patch",
      limit: 1,
    }).success,
  );
  assert(!schema.safeParse({ status: "review" }).success);
});

const descriptionDiagnostics = (fileName: string, source: string) =>
  runContractQuality(fileName, source).filter((diagnostic) =>
    diagnostic.id === "bakery-contracts/described-zod-schema"
  );

function withCatalogMutation(
  mutate: (actions: CatalogAction[]) => void,
  check: () => void,
): void {
  const actions = catalog.actions as unknown as CatalogAction[];
  const original = structuredClone(actions);
  try {
    mutate(actions);
    check();
  } finally {
    actions.splice(0, actions.length, ...original);
  }
}

function findCatalogAction(
  actions: CatalogAction[],
  name: CatalogAction["action"],
): CatalogAction {
  const action = actions.find((candidate) => candidate.action === name);
  if (!action) throw new Error(`missing catalog action ${name}`);
  return action;
}

test("generated source marks exactly the runtime action set implemented", () => {
  const generated = generateContracts();
  assertEquals(generated.actions.length, catalog.actions.length);
  assertEquals(generated.implementedActions, [...implementedActions]);
  assertEquals(
    generated.actions.filter((action) => action.implemented).map((action) =>
      action.action
    ).sort(),
    [...implementedActions].sort(),
  );
  assertInventoryCoverage();
});

test("catalog identity rail rejects duplicate action names", () => {
  withCatalogMutation(
    (actions) => {
      findCatalogAction(actions, "applications.get").action =
        findCatalogAction(actions, "applications.list").action;
    },
    () =>
      assertThrows(
        () => assertInventoryCoverage(),
        ContractQualityError,
        "duplicate catalog action applications.list",
      ),
  );
});

test("catalog identity rail rejects normalized route collisions", () => {
  withCatalogMutation(
    (actions) => {
      actions[0].path = "/v1/applications/{applicationId}";
    },
    () =>
      assertThrows(
        () => assertInventoryCoverage(),
        ContractQualityError,
        "duplicate catalog route GET /v1/applications/:param",
      ),
  );
});

test("catalog identity rail rejects duplicate MCP names", () => {
  withCatalogMutation(
    (actions) => {
      findCatalogAction(actions, "applications.get").mcp =
        findCatalogAction(actions, "applications.list").mcp;
    },
    () =>
      assertThrows(
        () => assertInventoryCoverage(),
        ContractQualityError,
        "duplicate catalog MCP name bakery_applications_list",
      ),
  );
});

test("catalog identity rail rejects unknown access values", () => {
  withCatalogMutation(
    (actions) => {
      (findCatalogAction(actions, "applications.list") as unknown as {
        access: string;
      }).access = "Owner";
    },
    () =>
      assertThrows(
        () => assertInventoryCoverage(),
        ContractQualityError,
        "applications.list: invalid access Owner",
      ),
  );
});

test("catalog identity rail rejects unresolved MCP default tools", () => {
  const broken = structuredClone(transport) as unknown as typeof transport;
  const mcp = broken.mcp as unknown as { defaultTools: string[] };
  mcp.defaultTools = [...mcp.defaultTools, "bakery_missing_tool"];
  assertThrows(
    () => assertInventoryCoverage(broken),
    ContractQualityError,
    "MCP default tool bakery_missing_tool resolves to 0 catalog actions",
  );
});

test("inventory rail aggregates missing transport schemas", () => {
  const broken = structuredClone(transport) as unknown as typeof transport;
  delete (broken.inputs as unknown as Record<string, unknown>).CursorQuery;
  delete (broken.outputs as unknown as Record<string, unknown>).Application;
  assertThrows(
    () => assertInventoryCoverage(broken),
    ContractQualityError,
    "applications.list: missing input CursorQuery",
  );
  assertThrows(
    () => assertInventoryCoverage(broken),
    ContractQualityError,
    "applications.get: missing output Application",
  );
});

test("native lint plugin enforces terminal Zod descriptions", () => {
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const direct = z.string().describe("Text owned by the contract.");
       const metadata = z.string().meta({ description: "Text metadata." });
       const helper = described(z.string(), "Text owned by the helper.");`,
    ),
    [],
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      "const missing = z.string();",
    ).length,
    1,
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      "const composed = z.string().optional();",
    ).length,
    1,
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const helperThenComposed = described(z.string(), "Text owned by the helper.").optional();`,
    ).length,
    1,
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      "const makeSchema = () => z.string();",
    ).length,
    1,
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const invalidHelper = described(z.string(), "TODO");`,
    ).length,
    1,
  );
});

test("native lint plugin traverses array and lazy schema children", () => {
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const validUnion = z.union([
         z.string().describe("Union string value."),
         z.number().describe("Union number value."),
       ]).describe("Union contract.");
       const validTuple = z.tuple([
         z.boolean().describe("Tuple boolean value."),
         z.string().describe("Tuple string value."),
       ]).describe("Tuple contract.");
       const validLazy = z.lazy(() =>
         z.number().describe("Lazy number value.")
       ).describe("Lazy contract.");`,
    ),
    [],
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const union = z.union([z.string(), z.number()]).describe(
         "Union contract."
       );
       const tuple = z.tuple([z.boolean(), z.string().describe(
         "Tuple string value."
       )]).describe("Tuple contract.");
       const lazy = z.lazy(() => z.number()).describe("Lazy contract.");`,
    ).length,
    4,
  );
});

test("native lint plugin reports schemas in escaping arrays", () => {
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      "const schemas = [z.string()];",
    ).length,
    1,
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      "const container = { schemas: [z.string()] };",
    ).length,
    1,
  );
});

test("native lint plugin traverses lazy schema branch expressions", () => {
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const validConditional = z.lazy(() =>
         condition
           ? z.string().describe("Conditional string value.")
           : z.number().describe("Conditional number value.")
       ).describe("Conditional schema.");
       const validLogical = z.lazy(() =>
         z.boolean().describe("Logical boolean value.") ||
         z.date().describe("Logical date value.")
       ).describe("Logical schema.");
       const validSequence = z.lazy(() =>
         (recordSchema(), z.bigint().describe("Sequence bigint value."))
       ).describe("Sequence schema.");`,
    ),
    [],
  );
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const conditional = z.lazy(() =>
         condition ? z.string() : z.number()
       ).describe("Conditional schema.");
       const logical = z.lazy(() => z.boolean() || z.date()).describe(
         "Logical schema."
       );
       const sequence = z.lazy(() =>
         (recordSchema(), z.bigint())
       ).describe("Sequence schema.");`,
    ).length,
    5,
  );
});

test("native lint plugin rejects static blank and filler descriptions", () => {
  for (
    const source of [
      `const blank = z.string().describe("");`,
      `const whitespace = z.string().describe("   ");`,
      `const todo = z.string().describe("TODO: describe this");`,
      `const metadata = z.string().meta({ description: "" });`,
      `const type = z.string().describe("string");`,
    ]
  ) {
    assertEquals(
      descriptionDiagnostics("packages/contracts/src/example.ts", source)
        .length,
      1,
    );
  }
  assertEquals(
    descriptionDiagnostics(
      "packages/contracts/src/example.ts",
      `const description = getDescription();
       const dynamic = z.string().describe(description);`,
    ),
    [],
  );
});

test("generation fails when an authored field description is removed", () => {
  const broken = structuredClone(transport) as unknown as typeof transport;
  delete (broken.inputs.ApplicationCreate.fields[2] as { description?: string })
    .description;
  assertThrows(
    () => generateContracts(broken),
    ContractQualityError,
    "missing schema description at ApplicationCreate.description",
  );
});

test("recursive description rail reports exact child paths", () => {
  const value = z.string().describe("Nested scalar value.");
  const nested = z.object({ value }).describe("Nested value object.");
  const nestedValues = z.array(nested).describe("Nested values collection.");
  const broken = z.object({ nested: nestedValues }).describe("Root contract.");
  const nestedMetadata = z.globalRegistry.get(nestedValues);
  const valueMetadata = z.globalRegistry.get(value);
  z.globalRegistry.remove(nestedValues);
  z.globalRegistry.remove(value);
  try {
    assertEquals(findMissingDescriptions(broken), [
      "schema.nested",
      "schema.nested[].value",
    ]);
    assertThrows(
      () => assertDescribedSchema(broken),
      ContractQualityError,
      "schema.nested",
    );
  } finally {
    if (nestedMetadata) z.globalRegistry.add(nestedValues, nestedMetadata);
    if (valueMetadata) z.globalRegistry.add(value, valueMetadata);
  }
});

test("description rail rejects deterministic defects and aggregates paths", () => {
  const defects = [
    "   ",
    "field",
    "Task.field value",
    "string",
    "TODO: describe this",
    "TBD",
    "A description",
    "Value for applications.id; format uuid.",
    "Generic bounded string value.",
    "description",
    "property",
    "value",
    "data",
    "n/a",
    "none",
    "unknown",
    "...",
  ];
  for (const description of defects) {
    const field = z.string().describe("Meaningful field description.");
    const schema = z.object({ field }).describe(
      "Meaningful object description.",
    );
    const path = description === "Task.field value" ? "schemas.Task" : "schema";
    const metadata = z.globalRegistry.get(field);
    z.globalRegistry.remove(field);
    z.globalRegistry.add(field, { description });
    try {
      assertEquals(findDescriptionDefects(schema, path), [`${path}.field`]);
      assertThrows(
        () => assertDescribedSchema(schema, path),
        ContractQualityError,
        `${path}.field`,
      );
    } finally {
      z.globalRegistry.remove(field);
      if (metadata) z.globalRegistry.add(field, metadata);
    }
  }

  const runStepDescription = ["Run", "step", "ID."].join(" ");
  const camelCase = z.object({
    runStepId: z.string().describe(runStepDescription),
  }).describe("Meaningful object.");
  assertEquals(findDescriptionDefects(camelCase), ["schema.runStepId"]);

  const first = z.string().describe("First meaningful field.");
  const second = z.number().describe("Second meaningful field.");
  const schema = z.object({ first, second }).describe("Meaningful object.");
  const firstMetadata = z.globalRegistry.get(first);
  const secondMetadata = z.globalRegistry.get(second);
  z.globalRegistry.remove(first);
  z.globalRegistry.remove(second);
  z.globalRegistry.add(first, { description: "value" });
  z.globalRegistry.add(second, { description: "number" });
  try {
    assertEquals(findDescriptionDefects(schema), [
      "schema.first",
      "schema.second",
    ]);
    assertThrows(
      () => assertDescribedSchema(schema),
      ContractQualityError,
      "schema.first, schema.second",
    );
  } finally {
    z.globalRegistry.remove(first);
    z.globalRegistry.remove(second);
    if (firstMetadata) z.globalRegistry.add(first, firstMetadata);
    if (secondMetadata) z.globalRegistry.add(second, secondMetadata);
  }
});

test("description rail rejects the templated description family", () => {
  const templates = [
    "Supplies foo for Bar. Encoded as uuid.",
    "Supplies height for inputs.CommentAnchor.image; encoded as number(0,1].",
    "Billing policy field maxTokens; encoded as integer.",
    "Limit usd value recorded for this budget account record.",
    "Input object for RunRetry; fields are validated at the transport boundary.",
    "output contract for Page<Message>; fields are validated at the transport boundary.",
    "Input contract for CheckInput; fields are validated at the transport boundary.",
    "Bounded string value identifying or describing this external ticket record.",
  ];
  for (const description of templates) {
    const field = z.string().describe("Meaningful field description.");
    const schema = z.object({ field }).describe(description);
    const metadata = z.globalRegistry.get(field);
    z.globalRegistry.remove(field);
    z.globalRegistry.add(field, { description });
    try {
      assertEquals(findDescriptionDefects(schema), ["schema", "schema.field"]);
      assertThrows(
        () => assertDescribedSchema(schema),
        ContractQualityError,
        "schema.field",
      );
    } finally {
      z.globalRegistry.remove(field);
      if (metadata) z.globalRegistry.add(field, metadata);
    }
  }

  // Same vocabulary, real content: none of these is a template.
  const nearMisses = [
    "Supplies the merge queue with the head SHA the entry was created against; the queue rejects entries whose head has moved.",
    "Retry policy field: encoded as an ISO-8601 duration, applied after the first failed attempt.",
    "Reserved USD value recorded for this budget account record at reservation time; released on settlement.",
    "Input object for the retry; the server re-validates the original run's lease before enqueueing.",
    "Bounded string value identifying or describing this external ticket record; providers may change it between syncs.",
  ];
  for (const description of nearMisses) {
    const schema = z.object({
      field: z.string().describe(description),
    }).describe(description);
    assertEquals(findDescriptionDefects(schema), []);
  }
});

test("description rail rejects an undescribed authored lazy child", () => {
  const child = z.string().describe("Deferred child value.");
  const parent = z.lazy(() => child).describe("Deferred parent schema.");
  const metadata = z.globalRegistry.get(child);
  z.globalRegistry.remove(child);
  try {
    assertThrows(
      () => assertDescribedSchema(parent),
      ContractQualityError,
      "schema<lazy>",
    );
  } finally {
    if (metadata) z.globalRegistry.add(child, metadata);
  }
});

test("safe output rail rejects denied fields and preserves JSON descriptions", () => {
  const unsafe = z.object({
    resumeHandle: z.string().describe("Internal resume handle."),
  }).describe("Unsafe output.");
  assertThrows(
    () => assertSafeProjection(unsafe),
    Error,
    "output.resumeHandle",
  );
  const generated = generateContracts();
  const schema = toJsonSchema(generated.schemas.Application);
  assert(
    typeof schema.description === "string" && schema.description.length > 0,
  );
  const unsafeRecord = z.record(
    z.string().describe("Dynamic output key."),
    z.object({ resumeHandle: z.string().describe("Private handle.") }).describe(
      "Dynamic output value.",
    ),
  ).describe("Dynamic output record.");
  assertThrows(() => assertSafeProjection(unsafeRecord), Error, "resumeHandle");
});

test("rendered JSON values use source descriptions without filler", () => {
  const schema = toJsonSchema(generateContracts().schemas.ArtifactVersionCreate)
    .properties as Record<string, Record<string, unknown>>;
  const metadata = schema.metadata;
  const branches = metadata.anyOf as Record<string, unknown>[];
  assertEquals(
    branches.map((branch) => branch.description),
    [
      "JSON string value.",
      "JSON number value.",
      "JSON boolean value.",
      "JSON null value.",
      "JSON array value.",
      "JSON object value.",
    ],
  );
  const objectBranch = branches[5];
  assertEquals(
    (objectBranch.propertyNames as Record<string, unknown>).description,
    "JSON object key.",
  );
  assertEquals(metadata["x-utf8-max-bytes"], MAX_ARTIFACT_METADATA_BYTES);
  assert(!JSON.stringify(metadata).includes("This branch accepts JSON"));
});

test("nullable JSON Schema branches require descriptions", () => {
  const schema = toJsonSchema(
    z.union([
      z.string().describe("Source value description."),
      z.null().describe("Null indicates that the source value is unavailable."),
    ]).describe("Nullable source value."),
  ) as { description?: string; anyOf: Array<Record<string, unknown>> };
  assertEquals(schema.description, "Nullable source value.");
  assertEquals(schema.anyOf[0].description, "Source value description.");
  assertEquals(
    schema.anyOf[1].description,
    "Null indicates that the source value is unavailable.",
  );
  assertDescribedJsonSchema(schema);
  assertThrows(
    () =>
      assertDescribedJsonSchema(
        toJsonSchema(
          z.string().describe("Source value description.").nullable().describe(
            "Nullable source value.",
          ),
        ),
      ),
    ContractQualityError,
    "root.anyOf[1]",
  );
});

test("native JSON Schema retains constraints and compositions", () => {
  const schema = z.object({
    id: z.string().uuid().describe("Resource identifier."),
    kind: z.enum(["a", "b"]).describe("Resource kind."),
    values: z.array(z.number().int().min(1).describe("Positive value."))
      .describe("Resource values."),
    metadata: z.record(
      z.string().describe("Metadata key."),
      z.string().describe("Metadata value."),
    ).describe("Resource metadata."),
  }).strict().describe("Resource contract.");
  const json = toJsonSchema(schema) as {
    properties: Record<string, {
      format?: string;
      enum?: string[];
      items?: { type?: string };
    }>;
    additionalProperties?: boolean;
  };
  assertEquals(json.properties.id.format, "uuid");
  assertEquals(json.properties.kind.enum, ["a", "b"]);
  assertEquals(json.properties.values.items?.type, "integer");
  assertEquals(json.additionalProperties, false);
});

test("description rail rejects pipe children without mutating them", () => {
  const child = z.string().describe("Output value.");
  const broken = z.string().describe("Input value.").pipe(child).describe(
    "Piped input and output value.",
  );
  const metadata = z.globalRegistry.get(child);
  z.globalRegistry.remove(child);
  try {
    assertThrows(
      () => assertDescribedSchema(broken),
      ContractQualityError,
      "<out>",
    );
  } finally {
    if (metadata) z.globalRegistry.add(child, metadata);
  }
});

test("worker results keep exact wire types, variants, and bounds", () => {
  const schema = generateContracts().schemas.WorkerResult;
  const reference = {
    artifactId: "00000000-0000-4000-8000-000000000001",
    versionId: "00000000-0000-4000-8000-000000000002",
    sha256: "a".repeat(64),
  };
  const valid = {
    leaseToken: "lease",
    fence: "9223372036854775807",
    localSeq: "1",
    status: "completed",
    result: { artifact: reference },
  };
  assert(schema.safeParse(valid).success);
  assert(
    !schema.safeParse({
      ...valid,
      result: { artifact: { artifactId: reference.artifactId } },
    }).success,
  );
  assert(!schema.safeParse({ ...valid, fence: 1 }).success);
  assert(
    !schema.safeParse({ ...valid, result: { resumeHandle: "private" } })
      .success,
  );
  assert(
    !schema.safeParse({ ...valid, status: "completed", fault: {} }).success,
  );
  const json = toJsonSchema(schema);
  const fence = (json.anyOf as Array<
    { properties: Record<string, Record<string, unknown>> }
  >)[0].properties.fence;
  assertEquals(fence.pattern, "^(?:0|[1-9][0-9]*)$");
  assert(!schema.safeParse({ ...valid, localSeq: "0" }).success);
  const assignment = generateContracts().schemas.JobAssignment;
  assert(
    !assignment.safeParse({ currentCheckpoints: Array(101).fill({}) }).success,
  );
  const anchor = generateContracts().schemas.CommentAnchor;
  assert(
    !anchor.safeParse({ kind: "image", x: 0, y: 0, width: 1.1, height: 1 })
      .success,
  );
  assert(
    !anchor.safeParse({ kind: "image", x: 0.5, y: 0, width: 0.6, height: 1 })
      .success,
  );
});

test("worker artifact content keeps normalized and raw bytes separate", () => {
  const schema = generateContracts().schemas.WorkerArtifact;
  const base = {
    leaseToken: "lease",
    fence: "1",
    artifactType: "log",
    name: "log",
    contentType: "text/plain",
    content: new Uint8Array([1, 2, 3]),
    metadata: {},
  };
  assert(schema.safeParse(base).success);
  assert(!schema.safeParse({ ...base, content: "AQID" }).success);
  const input = toJsonSchema(schema) as {
    properties: Record<
      string,
      {
        type?: string;
        format?: string;
        "x-utf8-max-bytes"?: number;
      }
    >;
  };
  assertEquals(input.properties.content.type, "string");
  assertEquals(input.properties.content.format, "binary");
  assertEquals(
    input.properties.content["x-utf8-max-bytes"],
    MAX_ARTIFACT_BYTES,
  );
  assertEquals(
    input.properties.metadata["x-utf8-max-bytes"],
    MAX_ARTIFACT_METADATA_BYTES,
  );
  const output = toJsonSchema(generateContracts().schemas.BinaryArtifact);
  assertEquals(output.type, "string");
  assertEquals(output.format, "base64");
  const rawOutput = toJsonSchema(
    generateContracts().schemas.BinaryArtifactBytes,
  ) as { type?: string; format?: string };
  assertEquals(rawOutput.type, "string");
  assertEquals(rawOutput.format, "binary");
});

test("authored field enums are enforced regardless of primitive type", () => {
  const schema = generateContracts().schemas.SlackEvent;
  assert(schema.safeParse({ type: "event_callback" }).success);
  assert(!schema.safeParse({ type: "bogus" }).success);
});

test("compatibility digest changes for nested wire contract changes", () => {
  const mutated = structuredClone(transport) as unknown as typeof transport;
  mutated.inputs.ApplicationCreate.fields[1].type = "integer";
  delete (mutated.inputs.ApplicationCreate.fields[1] as { bounds?: unknown })
    .bounds;
  assert(
    generateContracts().compatibilityDigest !==
      generateContracts(mutated).compatibilityDigest,
  );
});

test("CheckOutput field descriptions say what each field means before they state a bound", () => {
  const generated = toJsonSchema(workerActionOutputSchema("quality.check")) as {
    properties: Record<string, { description?: string }>;
  };
  const expected: Record<string, RegExp> = {
    allRequired: /^True only when every required command/,
    checkRunIds: /^Identifiers of the reported observations/,
    failedCheckIds: /^Identifiers \(checkRunId\) of the required observations/,
    observations: /^One observation per selected fixed command/,
    headSha: /^Full commit SHA the checks ran against/,
    baseSha: /^Base commit SHA pinned by the inspected repository profile/,
    policyDigest: /^Digest of the effective policy the checks ran under/,
  };
  assertEquals(
    Object.keys(generated.properties).sort(),
    Object.keys(expected).sort(),
  );
  for (const [field, meaning] of Object.entries(expected)) {
    const description = generated.properties[field]?.description ?? "";
    assert(meaning.test(description), `${field}: ${description}`);
    // A bound, when there is one, follows the meaning and never replaces it.
    assert(
      !/^CheckOutput\.\w+ (must|output)/.test(description),
      `${field} states only its bound: ${description}`,
    );
  }
});

test("compatibility migration approves only its exact generated delta", () => {
  const approvedBases = [
    "c05b428f0a9f970baccb5a36686e03760dbb10a0",
  ];
  const reasoningOn9677Base = "9677b7161ea65824fe216117934263746b47858b";
  const reasoningOn9677Digest =
    "sha256:a12b61a02d2609de3ffa030352d1c209d99e1078880fde31cad376a03caa533a";
  const answersChatOn03a0Base = "03a085d208dbd0419c0a3030c2298d03ca641056";
  const answersChatOn03a0Digest =
    "sha256:7899d81c9b1f46585e73da6055d8051f3180e7784138d251df98caf8a01b777e";
  const answersChatOn2b6aBase = "2b6a68902d1ed354777556d5fc9b090594b202da";
  const answersChatOn2b6aDigest =
    "sha256:7899d81c9b1f46585e73da6055d8051f3180e7784138d251df98caf8a01b777e";
  const secretRotationOn338dBase = "338d7eef62fecefe875922a4aa1f6e868ac3240a";
  const secretRotationOn338dDigest =
    "sha256:4762300a32f659c0a104180810f7f84d61c6ab468623fb03c2f14d581dee0846";
  const restoreReadOn58beBase = "58be481f817c8f2ab713dbb1e3c18cc4d5aabcc6";
  const restoreReadOn58beDigest =
    "sha256:e97dfbf998d6dc0ad89180120fb58415fdeb6589ca58c70d409179ace4769c3f";
  const answeringOn5166Base = "51660c29e553943c53fa24c4173dea0d8b32a866";
  const answeringOn5166Digest =
    "sha256:9b17dac143858606874b58557cc61e42953b0792abbe2b7a2df2fc3159dd1f8c";
  const startFreshOn12e8Base = "12e8f20dafe78a9ce3bd3dd9f7dc791fed9b7ee6";
  const startFreshOn12e8Digest =
    "sha256:e208eec732d8c5fad58d82ab933fe109d0ff5b3ee9d844fafcce9533c18a8765";
  const startFreshOnEc4dBase = "ec4ded1c83c13ea6c33b4e23e3eb3691be5bdfa5";
  const startFreshOnEc4dDigest =
    "sha256:e208eec732d8c5fad58d82ab933fe109d0ff5b3ee9d844fafcce9533c18a8765";
  const previewDefaultOn48f9Base = "48f973efc6e6e6f11343cb7cc53dfaa288463ffe";
  const previewDefaultOn48f9Digest =
    "sha256:a6f09977619a8ddfb870db4176df5444571be46a908f0b30bf72c9744d7101f3";
  const previewKindOn159bBase = "159be931cb42318b517b5745b326855d624f3dc3";
  const previewKindOn159bDigest =
    "sha256:67352c3f332c23d22ca45356cd0c71706a805b7d8c446ad884f9dd38ecd143ed";
  const storageThumbnailsOn208fBase =
    "208f338f5f7b33bfa9738fcb31a74b4b3d7f73cd";
  const storageThumbnailsOn208fDigest =
    "sha256:063528897bcf7b40e8eda9a3874e5484dc1e128c4476929543c17f4a56fb4747";
  const spendLimitsOn6631Base = "6631d238e2cd18d083114c76e44874fb18fc5075";
  const spendLimitsOn6631Digest =
    "sha256:be0d54b63a504fb878765e35cccca737f44632b2ecaeb070ac8364f6cf81076d";
  const spendLimitsOn5c44Base = "5c44098ddc68b50cb794c09d5e172a3ad8f31544";
  const spendLimitsOn5c44Digest =
    "sha256:be0d54b63a504fb878765e35cccca737f44632b2ecaeb070ac8364f6cf81076d";
  const spendLimitsOnB720Base = "b720e6f61726117336a25cc2c7476fabe3b8c467";
  const spendLimitsOnB720Digest =
    "sha256:be0d54b63a504fb878765e35cccca737f44632b2ecaeb070ac8364f6cf81076d";
  const spendLimitsOn4044Base = "40442cc1059dd72e8e890c11978c266dac77a756";
  const spendLimitsOn4044Digest =
    "sha256:c30e2610e4434570cbcfaa39ce82d5f36cf9acc5ede25aad201e8edbe7ddf20f";
  const mcpTaskGrantOn5a81Base = "5a813bc2c3ef044900858e68ebd9862d8b69b3bd";
  const mcpTaskGrantOn5a81Digest =
    "sha256:dc89b430c920b9aac59308358b0cb91a60b46f1bcd194caea269e83ad702168d";
  const skillReferencesOn761dBase = "761d7e8a171961964b8505ae5673bc183ca50eb0";
  const skillReferencesOn761dDigest =
    "sha256:273304aa2d932d8d367c6a20e4643794afcf2ed65432564f514d20baf1665e42";
  const codingInstructionsOn3c49Base =
    "3c4984173c9c749e2f05d059b25660d31d6775d4";
  const codingInstructionsOn3c49Digest =
    "sha256:c5ebc6c6b6b641537cb68d658b5b078605d149de34978e62a09a098a00f301ac";
  const stepRetryOn7aa2Base = "7aa2012c174d83fdfe52b800dd94293d7125229c";
  const stepRetryOn7aa2Digest =
    "sha256:f24a1ee7194a2bcd0e16bd1809d640a65e61d4a47584e562c1d18192cd1911ee";
  const stepRetryOn8f98Base = "8f98b5e1846edf6d01661d235e6c1f486725aede";
  const stepRetryOn8f98Digest =
    "sha256:d722b53560bb5b479724d123e0cdabdc0d177cc5c90539b437a58493e00c79f6";
  const pullRequestStepOn9a0cBase = "9a0c8a1941be8ae2de419a76cfc2dbf11a783617";
  const pullRequestStepOn9a0cDigest =
    "sha256:0444774676f22db6bb24d4cc95a62aca8cee1d01311e80957dc756740e966c2e";
  const loopClockOnB0d8Base = "b0d8fdfd71f503ab422750709a7f84696ac456ca";
  const loopClockOnB0d8Digest =
    "sha256:57306bbcee7318b9ee910dd148e38204d92b1d6c20b5b804daa3ae857e3f6f43";
  const seatMemoryOnC4beBase = "c4be6c65fd5cb3b6133ee827e27c3f2d8361a7f7";
  const seatMemoryOnC4beDigest =
    "sha256:a74300a2d37703e31390731f6d48c3a7cb0d7a3c54d3e2dc2f9daa0d8004699f";
  const seatMemoryOn5db1Base = "5db1a5d15a66cb8689e4726ddda28d0919b67253";
  const seatMemoryOn5db1Digest =
    "sha256:fc2452047737c8b8fa581d2488c711f5119a6dbf6bcc9a62b3d358123979b8f3";
  const seatMemoryOn866cBase = "866c6f6358ed6bf5b64279328cd4f6b4a6e5c8c6";
  const seatMemoryOn866cDigest =
    "sha256:3837bfbca403bfa35fd5d6c284b3a6ddf4e517c5edd4c58f45343c0a8b92db83";
  const seatMemoryOn956eBase = "956e4e01868ba8d33d362d515c3c6980ef992c6e";
  const seatMemoryOn956eDigest =
    "sha256:3c1caf712b879f3c635f00f16c8e3e92382dcae6cbc796fc9add2962810afa96";
  const seatMemoryOn74f0Base = "74f0566fa0cae010d40714ea6bb5f23fe3df98df";
  const seatMemoryOn74f0Digest =
    "sha256:9b477e38027cdf0fa875070b14a438a029ff9d3c40de94d215dabe0948ff665a";
  const seatMemoryOn4f1aBase = "4f1ada9184ad2356d029ac4c3fdee5f1ea1eae68";
  const seatMemoryOn4f1aDigest =
    "sha256:cd5610df66f67fa52bbcab290cb5f9801489bc9bdd0495faee3fb78a8c22b654";
  const seatMemoryOn5578Base = "5578277523fcce0bff6b5d53115ee68d8aa56f55";
  const seatMemoryOn5578Digest =
    "sha256:35c289144c067da405bd8cfe3d713781bfbfbdff11f3b551632ef65bcbe4b78d";
  const seatMemoryOnMainBase = "9b61120abd97438d096b2e02e10343f6d6fec7e4";
  const seatMemoryOnMainDigest =
    "sha256:35c289144c067da405bd8cfe3d713781bfbfbdff11f3b551632ef65bcbe4b78d";
  const maySaveBase = "93e1eac1afb402fa770c1d02f7789d6444b53430";
  const maySaveDigest =
    "sha256:b624ff7364e70a4927e583090fa7ba09ac7e364cb5e892d9ff34dd1f53803e5a";
  const seatMemoryBase = "0c6eacb88669979c31d51ffafecc4feebe12a140";
  const seatMemoryDigest =
    "sha256:5c56178995a7cb1d24a819598c6a2bc2b9940051175e10879ebdf9761dba1008";
  const writtenReviseBase = "323016afb25960581c1cd3d5814d057050361984";
  const writtenReviseDigest =
    "sha256:c3792da320d1cbc63b27510f945c99d1a59c714bfdc9e7762e9a7ff4cfb1ddd8";
  const stuckSeatBase = "39c99858767b09e034ef13bf71e7d91416540ff8";
  const stuckSeatDigest =
    "sha256:75d3f3e68ddf9375d8b58e61cd2267bb05332bbc77153f9c48489b8209b0791d";
  const textContentBase = "9fa468fa6d9599570d28119f728d712099506098";
  const textContentDigest =
    "sha256:8f9c32c6285b99172709520e8c4373d97008279d173f6da79e10cfa107e876ee";
  const teamLimitsBase = "ed424e7dc771c66bb5493ca4133d2f39bb9af226";
  const teamLimitsDigest =
    "sha256:002a8f891a5dde6b2c33167cb710ca2651a50f39d18807cf4dd0c6d686aa1434";
  const beforePersonSeatBase = "8188d3c87a25308f3891352e0e95720c39b8d2cd";
  const beforePersonSeatDigest =
    "sha256:928e2d816dd9fdeafbe0376291a94434ff26b72efb1204d0371a4189bb265541";
  const presetFileStateBase = "1b6fd9ac833246cfef528b6b8ac064399576f199";
  const presetFileStateDigest =
    "sha256:2fb1c51517142d15f11c34413764d7cb369581f888799bd88f924b1f96dcfe8e";
  const hiddenTargetBase = "66ea4ee2ee0a8f58c35fa1d14a7417f188a8a0a1";
  const hiddenTargetDigest =
    "sha256:5f4ee0bcc9c6cfc3a656024243d5ec3fbaa186db2945b4ba030572423a40df17";
  const targetAcceptBase = "66ea4ee2ee0a8f58c35fa1d14a7417f188a8a0a1";
  const targetAcceptDigest =
    "sha256:4b0846ab5807d8101185570d04a828060ef9212a8ff46f13539856a274b50f26";
  const fileChangeBase = "2441f797a8ad917db36f69b26395dd644a6cc711";
  const fileChangeDigest =
    "sha256:d026c4603b1b4be29cf2b68e2395a47591bcb3b46fd16dec0c8dc7beec615355";
  const presetTargetBase = "775421a64e228a200054e8bdd045b72f63bb6602";
  const presetTargetDigest =
    "sha256:fdacec12dcef4b1b8cb0787add54897bc67bdbf578b850b7f1abd63ba57e40a9";
  const givenFoldersOntoTargetBase = "46dcc4928dcad3592a9c44de22a0ed5dc6cdd18b";
  const givenFoldersOntoTargetDigest =
    "sha256:579555fbbb3bc87a5114b9080d6cf0def94acd394ff61168c213e7d8f7a93fd3";
  const targetOntoUploadBase = "0ea5d5318c91e64cd1f6534dbc3716f3e4d3d19a";
  const targetOntoUploadDigest =
    "sha256:ba844ec2d3d3761bff383829b5aa8090d81109e09340dd288b8f8a5198e084e4";
  const uploadOntoDeliverBase = "8afce57340be5283683a7c4ebe717dfe644ca918";
  const uploadOntoDeliverDigest =
    "sha256:25becf40397c44c4ff591313892afff85623328648c627f89396c1a349d80aa8";
  const requestLimitBase = "1d2b8ae5229d253f7a424b9b8fd8903c39fb3d8b";
  const requestLimitDigest =
    "sha256:25becf40397c44c4ff591313892afff85623328648c627f89396c1a349d80aa8";
  const searchWhereBase = "7b8d59fcc5cb50cf8d12f4f8c5a4eea7dc7a93ee";
  const searchWhereDigest =
    "sha256:6282901cc07276cea3e338ff21ee93cab6234e0651537414e2836e5fec04430f";
  const uploadPublishBase = "e50e229b1b2bdd64d55b0e4d89a07629f5d78243";
  const uploadPublishDigest =
    "sha256:cd46b6c91ad588e07942ed6f5e6dd338ede57fde542d2fa5b2aa1b9dbe2655e1";
  const folderInputBase = "dea90361efabf5e38e9e71a16710a31a104ceca9";
  const folderInputDigest =
    "sha256:4556b061642ae8e8304e35aa7cf193c9627e1ddb4de0f25bff531683ffa989cc";
  const catalogKeyRebindBase = "31b20eda50f0311cbc195a9eb19f8a79cdd66c19";
  const catalogKeyRebindDigest =
    "sha256:d9a02800f2609d67448ee5dd81832a763810cc9ca133e34982e2f003a3d5e66c";
  const catalogKeyBase = "efbed25ed2f437d46a36c88a7cd1a09338bc854e";
  const catalogKeyDigest =
    "sha256:2df77c2ee36a0b719eaba8abc6199d70395182a3e7cc5ed425cdf3969a02a4dd";
  const signingSecretBase = "33bdddc5e6cf3d2ff92453e9954320abc9b1502d";
  const signingSecretDigest =
    "sha256:f01c2d59a99ca76043fe2ecab9c35ac1e416b7d7cae44db045f8a700a4e41039";
  const scopeApprovalBase = "c2ba1023e31fda5cb230297aec915b823bc2cd50";
  const scopeApprovalDigest =
    "sha256:de00cc6ed9ea27d6d0d4df0234e813aae68bef61317e2c8493f87c5b9c7941fb";
  const contentPresetBase = "52123eaec678e5bed4a665a192c3fc5be242713e";
  const contentPresetDigest =
    "sha256:f0621aca7c83114016cb0c573ffeced16c4e942d617636525679709e84111f5b";
  const repoFreeBase = "dacd3c4557692fbfbe00abc1d87d0eded9bbf1c6";
  const repoFreeDigest =
    "sha256:84dad3f29f78a0fa6f34c7dbc48a50b8629f555d6b022968ab7c246c1d5f8852";
  const effectRenameBase = "b330ea76202d73bf30ed62891e766d070d3c3c78";
  const effectRenameDigest =
    "sha256:5b5d71ab1a40233588e0f99fa4f9bd279831a460f237c5014142522eee031a98";
  const autoUpdateRebindBase = "c5e6cce0cc9d8951e580f1d592a35ab8b339e730";
  const autoUpdateRebindDigest =
    "sha256:25270bf19f8cf9a8cea75b993ea54f845f32962ffe818b59d3fa1e3d4ad3ddab";
  const autoTriggerBases = [
    "2edb157338f7db2c75cbaf3d91fa17223395d3fe",
    "ce8b4dd36397acdba4e349a6506aed60ec497a29",
  ];
  const autoTriggerDigest =
    "sha256:f3416313a7c7195cbcfee73c1762b79858d0bb8e998475ce0ec45511206136aa";
  const caseCountOnMainBase = "62114a75eabaa9bca4bef24fe69516bbad19e251";
  const caseCountOnMainDigest =
    "sha256:38466e3a579d5c6a9628299e432614ca97cc55f4a1cdbe02739f88fa5dae2f31";
  const caseCountRebindTwoBase = "23848e3a93452fcbd91fc751514353ec95d7c921";
  const caseCountRebindTwoDigest =
    "sha256:38466e3a579d5c6a9628299e432614ca97cc55f4a1cdbe02739f88fa5dae2f31";
  const proposalReadOnMainBase = "5b31f677f4d76ec9157dcf0839347bbadeebe91e";
  const proposalReadOnMainDigest =
    "sha256:f717fb0ac893230550a63ae7ae45ce6807728e73f6624633844ca2ec95bfb9fb";
  const proposalReadBase = "d07961d5ec79cd6ed4cd78089eaea15f69fb029b";
  const proposalReadDigest =
    "sha256:f717fb0ac893230550a63ae7ae45ce6807728e73f6624633844ca2ec95bfb9fb";
  const scorerAgentPinBase = "a2812df11038697d60f1cba82e2883f4ee03d5a3";
  const scorerAgentPinDigest =
    "sha256:03261d8b26fa7eb4008bb46692f0e7c0990e27d7d16febdb8941f3ee94c17dda";
  const draftOriginReadBase = "868347327e08de2bdeea36c3aa3812fa16f11415";
  const draftOriginReadDigest =
    "sha256:03261d8b26fa7eb4008bb46692f0e7c0990e27d7d16febdb8941f3ee94c17dda";
  const draftOriginReadRebindBase = "9e9eb45b472b533b1b9f8cb926aefa33448bfa4e";
  const draftOriginReadRebindDigest =
    "sha256:0b7501810fa56adc61dd271d0c0440b452d649045cd5b212678b93a5be8c1d1d";
  const draftOriginEnumRebindBase = "4216d2937556d52f6a5a5e9c443cc3535f73cb4f";
  const draftOriginEnumRebindDigest =
    "sha256:40ef6c60d59ba2471105b9d211e01930df84ac9a656b91738fef3a4385885129";
  const draftOriginRebindBase = "f4b3496363c157fd5d5b5de7ba2397ac63be729b";
  const draftOriginRebindDigest =
    "sha256:cc0cf5997e9373e0c7f82569bff3ff20e9538658a7fa9f9175e491705673b5ac";
  const rollbackWordingRebindBase = "76bbcb53251beaab39624a46bf9fa6b738900502";
  const rollbackWordingRebindDigest =
    "sha256:1605d4491c53b503bbebe0f7c4949c923e0b43e2b9f781dc7f8359ef7f27b3de";
  const batchRunRebindBase = "bf651b3dd23c3533ce15aed259234e0f8c47f73c";
  const batchRunRebindDigest =
    "sha256:1605d4491c53b503bbebe0f7c4949c923e0b43e2b9f781dc7f8359ef7f27b3de";
  const batchFieldsRebindBase = "a0d2618e4daaa6003ff89ac88b07c7240b599df1";
  const batchFieldsRebindDigest =
    "sha256:570a48a739dc1978a10e872ff0ca3a6c2b825ea9686c6b7089341dba260aba16";
  const batchRuleFieldsBase = "f71fb93381d0aeb7399d670efb36516e6eaa1ccd";
  const batchRuleFieldsDigest =
    "sha256:570a48a739dc1978a10e872ff0ca3a6c2b825ea9686c6b7089341dba260aba16";
  const comparisonNamesRebindBase = "4a36be5e428a21635f7c821622b4f7eb6763a477";
  const comparisonNamesRebindDigest =
    "sha256:e4adf2dbf4b7d7a3b59230259dbf384397914c0aa7cd4f52af70b3870e0a949c";
  const comparisonNamesBase = "55cc9fd32463d3126f757bbbda06b0ea20e8c55b";
  const comparisonNamesDigest =
    "sha256:d20c4c8068369048aaaf44aed87e9993224126b1e346cb775e29e6e78ee0265e";
  const deployLinkBase = "9fce53bc21a82588939834677505de3af319c883";
  const deployLinkDigest =
    "sha256:e4887fa925023a718e375f33a92bca988bae47b21c5636ec9a8b803af5f1b0c6";
  const deliveryTraceBase = "fefbcc335331bfd9274fc99f39e40de07734531a";
  const deliveryTraceDigest =
    "sha256:049a7dae0e4552b117e7f68dcf4967a25cfe05502365cebdff7f5209b52a366d";
  const mergeEvidenceBase = "7045824ccfbfce30e8bb7d37ff9b144e837ac445";
  const mergeEvidenceDigest =
    "sha256:6d24607363b14a320f408e5bc6c049b3487ca4d29de7bf48686da3fbbd01c289";
  const latestReboundBase = "580bbc5c90cbd4d6cb78f926e66516dcd6d9bb71";
  const latestReboundDigest =
    "sha256:ba1ed0309df8874d5616d274669ace9d6b601473266f5091f1c1c1c004b2a74b";
  const reboundBase = "83d0810e783386c22059c91b38bb3c66cd57d020";
  const reboundDigest =
    "sha256:aa4b3b3e4600afaddbbb7dbf72b0fe69cf3d6518034ef66b34112e742fe121fe";
  const newestDisplacedBase = "16d390d9f4e29e7553b15d33df68072737dea838";
  const newestDisplacedDigest =
    "sha256:26f0b9a92e97b062983315b619ae8fb1de86a967008338dca0557f8e7a2634b6";
  const latestDisplacedBase = "5727e380f8f7aa93f831a78f9a4b0b7aa7118bf7";
  const displacedBase = "5832b8f5b942ce69ed09cb5de298cb415acdcd74";
  const earlierDisplacedBase = "0b3623799c20689eaa9efd75b4a01b0dc016d545";
  const earliestDisplacedBase = "7f7fc04050137af9a8aab2218ae62817e370f86b";
  const displacedDigest =
    "sha256:1814fb2ef9b285557323867303ec12a05e7b8b16a6254bee9dfad49279197906";
  const olderRebindBase = "c0bf7912017fdfd9028d41d802b7d07eed703d27";
  const olderRebindDigest =
    "sha256:003fab5f1bd5116cf33a43e1256cad240c87f6604bfcca13ef921887c86759ea";
  const approvedDigest =
    "sha256:67da81c9276502286f3101ee986bec5a00317eb70cd8ff8a1561a798d52878dc";
  const rejectedPriorDigests = [
    olderRebindDigest,
    "sha256:309dcdf280769132dddc36873b29c72898a8d69619508d60bcd03c68d4ef70b7",
    "sha256:c66257339bb460acab9001cc7c2e020bb9388bed94b4c79ca1934c6a74517c47",
    "sha256:b692072297a2e69ad6943738f741ce8e28655ba0a69bd4ade53f50b531059d7c",
    "sha256:018de227d608ff952e05a93b2ffff2745744cfeb23645fc0d6a64ef75caad4ad",
    "sha256:0e8b862571c861c16f136674b468212b4fc210e92877f62be9a6298a65b97d5d",
    "sha256:ff37898da6b565f7b9d7c76450e0ac3d01ba17491225142d850d032247de1d40",
    "sha256:add58b14b290c8f2176b02b021dce8f21715d46d73cef62a98b6d730d51d7a37",
    "sha256:add58b14b290c8f2176b02b021dce8f21715d46d73cef62a98b6d730d51d7a37",
    "sha256:add58b14b290c8f2176b02b021dce8f21715d46d73cef62a98b6d730d51d7a37",
    "sha256:add58b14b290c8f2176b02b021dce8f21715d46d73cef62a98b6d730d51d7a37",
    "sha256:0bbabd551b69f0ddfd6b703a1f0c13533230373f621b89a98d4080f2b563abaf",
    "sha256:4f68ecf91b8b89950636437ce16000b33214b2331811e4c64122e551119c3390",
    "sha256:494e60e9587aa9c34654b1934db426431ce76def297af370a4ab564ff3fcb56c",
    "sha256:430f74a08ee14e5b73d8dfd8f59f1f6225b351f58d13fa86ddd92fccb2df91c6",
    "sha256:68e2e4f1029d8d60d39772d0e7d5d178c3962a4829be87e2297c5dd5c87c1c4b",
    "sha256:1ec459bf5ae9d35a0ed8c4b1ee4b7eab3e4ced338a43c23e26263b19131c87a1",
    "sha256:9a4b621950edc9002b59ed5995941988e7de3552225b20f921c43e4d2d072761",
    "sha256:070b45b9314e52dcbf408223a33a00c3cc5799d2469a4d660948cbe150266825",
    "sha256:9b65c56c63f5da75bdbc39b9f6df85df27e2269894d48b2d8a4e4893027c7c80",
    "sha256:37ddd6ede1b7e1bdddfe1cdd46be0f0a1cc0e81f1a28fbd589b6403aab6a8dd4",
    "sha256:3d408ef1eae1f833ed1bd09b5256aa291120d54d029665a15cd2a8beae7e8db6",
    "sha256:224dd91d0460f916fbe50dc011dbe58e4350711786c0cec3adac5d49ecc7faf2",
    "sha256:a667b25c30640cc23b2e5478b7a8f3022065d774392eacaad3b2f683939aff50",
    "sha256:73834fa4bcbc8621befaf608164a4e3b65e638e330df12d01475e21f437ca44d",
    "sha256:69dc7039ce4346b5f82d2c89a7b45be58d3a300179d75760d33cfabcb07708f2",
    "sha256:4263d62fe87eff3bef2a814da4aa73e6153d1653c6003b969d47e9f4b64c8492",
    "sha256:923ae300943dcf274794156ecb4f89223c16bbaf682f0b7703ec72b480450558",
    "sha256:a3e493119604f361c23da81f325627e5828c3db4aeda7a041762f8261063242d",
    "sha256:e892eef376c870b79b8210829a682fe4e86b972d76769e2235fc5611823953f9",
    "sha256:da4e6483b255d84e1026de9d528ed29eec7f66cbf2c91a13ee098fae305b27d4",
    "sha256:dfb93dbcdaae42681e1df17a992922022317bdee693ea613c448d0cd4d5bb227",
    "sha256:5cfe619f3601d1696c8f0643474401b857405396750e3e4ed297c62a0e6e9b81",
    "sha256:c1996b1fc81811d3ce7edbef9c5698b84f446d7720c11b44f292e22f89f5d97d",
    "sha256:ff538cd915f6d61b5380041e74552e8a88b92ebdd2cdb951a1ecfc473476f70a",
    "sha256:1e1d9c816de830faaf4a12c468d48b35b9092a5c942a988d02b576a0c3ba90e0",
    "sha256:7fdf7f4cab7d8bc4e549446360745ac97604f1823868ba31468e388443d2c878",
    "sha256:93dcc2c799710062968576c51349cfe653cab30f5d2fcc79005cbe40c4b33d60",
    "sha256:6435d430785cdd02cd46f7c20cfd50f948fc8d150c9f25569f7a1607f6bd3510",
    "sha256:c17f15607b4be762ee4e841de9a78bde86205e75e21e3e1250b6ec8b365fc42b",
    "sha256:c78aad39084ab9d042421352cd09289f813824a2401ca31fb6393d1c5d8227b5",
    "sha256:1e2f7fe27048902faf0a389fc9bca077e87eaa352d2f2060895553b6a4dcbbec",
    "sha256:336e32b49c2aa516f8232377beb40ab3d7a7bebdbda30a1bd1019b33b130387d",
    "sha256:3bef92341f21d5c6ee95f1e6542af4ef8dba8d737c2faaa6beadc2c35baf1b36",
    "sha256:d87839285c112fac2b5925245abe6f0d4bd0848eb923e14ecfe7646106d3c496",
    "sha256:59637abebf5043c336419e3a42b11de81aa8479d868a127899fc78f8b3cdd9cf",
    "sha256:393b36f5c49fb96bbc82859df4b39c3297596c0cff3da77fe693c7b8df2f8ec5",
    "sha256:eedbdc84e4bd67a251ed2a5811497c30aba5d2ee834616c3f0aa8fcab5d880c3",
    "sha256:b0aa3c0fb7f9e6a37dee6a78a090cd72f212aba7b6ac914e7739c2936e3a9431",
    "sha256:d1c89fac9f7cfc3f9f9eb7fe5e1cb3ddb2ac1aa8d61a8a77337ccc4c718f1044",
    "sha256:dcceb92c88a39796bd5376ae687048e7998b8c01860a67b985b5138a69cc0af8",
    "sha256:2fa2993bb0ca7d53a909e8d45f0258515c123bc060d8b3d984f2704f3192ddc9",
    "sha256:2fa2993bb0ca7d53a909e8d45f0258515c123bc060d8b3d984f2704f3192ddc9",
    "sha256:3862305167bbc2697c64c31a5613caef43a0841fbd8264f4e24dcd51a68e00a0",
    "sha256:3862305167bbc2697c64c31a5613caef43a0841fbd8264f4e24dcd51a68e00a0",
    "sha256:311c017bb0b9c8be85b5d789fa465ad2c2073a917168ca5edbf1130964874590",
    // Displaced by the #63 release page rebind onto main 03305bcbe: main's own approval on 2864ff3cf, kept unchanged.
    "sha256:29f2c36d33afdecc79f3465c7a3cb9e355afab0dd86fa13acfc86dcf154d80de",
    // Displaced by the #422 PR B rebind onto main 2864ff3cf: main's own approval on 0a4d1eb16, kept unchanged.
    "sha256:ccdb73044818cceadc5b2cedb97217d7abce69ddff1583f50487aa5bae49b6f1",
    // Displaced by the #436 tool gateway rebind onto main 37a0f9585: the earlier #436 approval on c81df5445.
    "sha256:cffc2bff0b920ddee9258f8aad12988d9b3f7715c4a5d237faa2f4a23f24fbe7",
    // Displaced by the #436 tool gateway rebind onto main c81df5445: the earlier #436 approval on d800f8e4e.
    "sha256:0061a57e9f06a2c4fc8f49da6ff2f436815d71e41fa77002285281b6bb07c81f",
    // Displaced by the #436 tool gateway rebind onto main d800f8e4e: main's own #435 tool.call approval, kept unchanged.
    "sha256:5dde3eae9c99876345ec310354e42e5952314e881a10159b86c296236215b0ee",
    // Displaced by the #435 tool.call rebind onto main 86bcb19f9: main's own #74 skill reads approval, kept unchanged.
    "sha256:aba04c851659afd475038e58d642529fc7bf47e8bfa80794a91e89dfeb8e7d4f",
    // Displaced by the #74 skill reads rebind onto main fa5a18a8b: #427 offline runs (slice S1) by dev-server on ...
    "sha256:f1e86ff0e9cb02332784e0c5360acc8a18006cf468517ae116c4b3920a422423",
    // Displaced by the #427 offline runs rebind onto main 37671299c: main's own approval, kept unchanged
    "sha256:cba657d3b5e61ad4d178963a28b853b3413fa520ea24aa07bbf57d0c42fb6e6e",
    // Displaced by the #24 rpi.research rebind onto main 1905d2af6: main's own approval, kept unchanged
    "sha256:770002e627c102f3452a904db4196bd79dcc9f44933000d6814e1067193e04ca",
    // Displaced by the #24 rpi.plan rebind onto main fb86250ab: main's own approval, kept unchanged
    "sha256:d39302ddce6dc9fda8e6a4a80f4b854b604e12c2f749a38b7252831a291f58ea",
    // Displaced by the #406 workflow starts rebind onto main dc0a1e628: main's own approval, kept unchanged
    "sha256:3428fc0daed512dc4b5b86a3b937270ba7a3740191e24b1e2b90ff6cc2f49765",
    // #39 proposals read by dev-server on 2026-11-22 under the owner's standing breaking-change authorization (20 ...
    "sha256:b7783aa18b7e646a6a052a3735b601fac76c9523d0b4b3eabc3509250d7a6250",
    // #42 and #74 by dev-server on 2026-11-22 under the owner's standing breaking-change authorization (2026-10-0 ...
    "sha256:e2186db90c4ab331ef2d618e8a37454155a10040e69f5a1367165582e5edb32f",
    // #42 and #74 by dev-server on 2026-11-22 under the owner's standing breaking-change authorization (2026-10-0 ...
    "sha256:c3794204f1e29bc7ea756ede5cbe7bcd8301df62f8bfdb1292386ace01dfa748",
    // #431 private skills web by dev-web on 2026-11-22 under the owner's standing breaking-change authorization ( ...
    "sha256:5d80c418459b0d5865f0de9e6b8952cc0930ab9e4aa457760c3bcc56873a9378",
    // #72 handoff read by dev-server on 2026-11-22 under the owner's standing breaking-change authorization (2026 ...
    "sha256:841cef85d52d11f531540be0ec23de9b726c9029570bf9c724d3931350a6de9a",
    // #59 slice 3 by dev-workflows on 2026-11-22 under the owner's standing breaking-change authorization (2026-1 ...
    "sha256:a8721cd04c1c5c1fc4036cd270953f30dada8993bfc16abdc29bca0373c60f74",
    // #41 versioned evaluations by dev-bugfix on 2026-11-22 under the owner's standing breaking-change authorizat ...
    "sha256:5835d700baff5d3a6db269f82bf2d2b6daca1ca25e16f1d6cf287e8a41315345",
    // #25 maintenance (slices A, B1, B2, C) by dev-server on 2026-11-22 under the owner's standing breaking-chang ...
    "sha256:0e92d311a1f2274c39ae8f13895c0b7423df24a3b62458e2f278fbd990e255b2",
    // #25 maintenance (slices A, B1, B2, C) by dev-server on 2026-11-21 under the owner's standing breaking-chang ...
    "sha256:dd56648af7ba5523cc95bd57715731a20eaf66a21f32266d21629f61f634027c",
    // #25 maintenance (slices A, B1, B2, C) by dev-server on 2026-11-21 under the owner's standing breaking-chang ...
    "sha256:2199a6ed830ff45d9b59b5fe83b40c9f92dd0b0594789e40e697003d74dce978",
    // #70 one-paste link by dev-server on 2026-11-21 under the owner's standing breaking-change authorization (20 ...
    "sha256:74cd9dbc5efe4ab6e8ddf44bd016fa24bcc95b07c43255cccde24f19183f763f",
    // #25 slice C by dev-server on 2026-11-21 under the owner's standing breaking-change authorization (2026-10-0 ...
    "sha256:6da4387e06fe3baf8453668e397561d7b4ac346ed9012201f9ea7409f987e74c",
    // #70 one-paste link by dev-server on 2026-11-21 under the owner's standing breaking-change authorization (20 ...
    "sha256:503059407be95022ac2cbf30a6e2560f71d4c1cf358494228b80ac079b5b5561",
    // #59 ask 9 by dev-workflows on 2026-11-21 under the owner's standing breaking-change authorization (2026-10- ...
    "sha256:410873c344d34c4871c225fa82e132a5134f68d02f15c29bd41b15d58afb1efd",
    // #59 ask 9 by dev-workflows on 2026-11-21 under the owner's standing breaking-change authorization (2026-10- ...
    "sha256:5dc2c61e686ac8085c96decf85c409151156899804ac96cdd55561268eaeb5c2",
    // #64 E4 server by dev-server on 2026-11-21 under the owner's standing breaking-change authorization (2026-10 ...
    "sha256:342031789a41b0d6954e7d86e02bf0427dfe01e81fe8b20108e71c4f5e36f370",
    // #64 E4 server by dev-server on 2026-11-21 under the owner's standing breaking-change authorization (2026-10 ...
    "sha256:512ee3f1b960b1871b2f3dad5ce2e26e387d318f82e0553bc8da73b9731a6914",
    // #80 point-in-time P1a by dev-server on 2026-11-21 under the owner's standing breaking-change authorization ...
    "sha256:72801058163e0c9d7f8eefb0fbabdc15b7fc436355124e42ab17b78394aac147",
    // #58 item 3 rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authorization (202 ...
    "sha256:dc9bc9faa37e598d625d1fb669b99daaa3a52e6492cc63feebb4f07363963f31",
    // #58 item 3 rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authorization (202 ...
    "sha256:282e7c27884d1391ae1a77fd9d18c934a7e8f93033f0bdbbec81965c31b313a0",
    // #58 item 3 rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authorization (202 ...
    "sha256:aec7dd9ef6d8ecb08c7c33c910f664b11dfb3bf15c7c9a05bfd269ee9cfb1544",
    // #58 item 3 rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authorization (202 ...
    "sha256:51e88572c295c52a4d4c78d5215a9f166f47c2aa448eadf3f50c1edbec4da04e",
    // #46 slice C line-count rebind by dev-server on 2026-11-21 under the owner's standing breaking-change author ...
    "sha256:b0253a3aff00da400668344c5c722ef264a95cac2480a9daefb10d4a985f76e0",
    // #58 batches slice 3a rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authoriz ...
    "sha256:2faab4e9a06dac179b8cea4f14b8d780bfbb6765d9439579a1c58695ba9ca689",
    // #76 plugin pages main-merge rebind by dev-server on 2026-11-21 under the owner's standing breaking-change a ...
    "sha256:1c141ac78d679b2bc98ce7f6ce69d5aa91aeed6c893e5f18fa8e264b319de2c3",
    // #75 evaluation names rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authoriz ...
    "sha256:da92d61ec30ee51d5af5b216449f1be52859fd22b13f921b6d078680cdc62bcb",
    // #70 chooser server re-bind by dev-server on 2026-11-20 under the owner's standing breaking-change authoriza ...
    "sha256:f485f696f3c4ca7f6b0f0e704bd118266e1c9ac0288e4ea77ed633a16697b6cc",
    // #448 S8a version provenance by dev-server on 2026-11-21 under the owner's standing breaking-change authoriz ...
    "sha256:310d095913989f75555035f8881bb459ef84b9b2fb0c8aa148faef3df220c930",
    // Main-red rebind by dev-bugfix on 2026-11-21 under the owner's standing breaking-change authorization (2026- ...
    "sha256:27f0cef78077fdb96b37869109edce7e61a49fc90011a81598c4f8fa9bc31341",
    // #64 slice C cutoff re-bind by dev-agx1 on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:1cf004af3771a81ff0bf65260951658a68ad86256ac348a92f3a29fe91d3f759",
    // #64 slice C cutoff re-bind by dev-agx1 on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:6be79e65f8d6390329197e6eeb666584a52b9104710badda9373f31cf33eb4ad",
    // #64 slice B quiesce re-bind by dev-agx1 on 2026-11-20 under the owner's standing breaking-change authorizat ...
    "sha256:8e68e8856af05cf093594afce7f54f58b31f1ee7e41065c23fcfeea17847cd05",
    // #70 slice 2 waiting-on-a-model reads re-bind by dev-server on 2026-11-20 under the owner's standing breakin ...
    "sha256:1f25130262c7f1a06b80a55cf63474047fd0dbd37cf8234a0898539354af3c69",
    // #739 Monitoring server items re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-cha ...
    "sha256:8a47341c72a1ca31d7f92cd3abdcfe15f9276ecca081f9947301907b1b16ee7b",
    // #70 slice 2 waiting-on-a-model reads re-bind by dev-server on 2026-11-20 under the owner's standing breakin ...
    "sha256:4c7ce0ae4caa534c2ceec4f5b125ffe45a2e213b8f9d484be0365ab13c20c517",
    // #739 Monitoring server items re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-cha ...
    "sha256:ea083571589f6da83d51efd60ecc88fbd387f29186d2f2c3bc01a7b685481c53",
    // #57 slice 2 merge-queue reads re-bind by dev-server on 2026-11-20 under the owner's standing breaking-chang ...
    "sha256:af4c0cec80238c9475b30cfa542fdfbf918f4f1b892a86332649bd1a90474480",
    // #739 Monitoring server items re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-cha ...
    "sha256:78b2f8ca7fbaddc4dad1b5aa7aa413fc35aa31bfd8480a2839765308b1d021f2",
    // #739 Monitoring server items re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-cha ...
    "sha256:b6340fefd73f1155f0b70b57f61530f9a538d482b7816f4588851b78f52c1123",
    // #739 Monitoring list server items re-bind by dev-workflows on 2026-11-20 under the owner's standing breakin ...
    "sha256:a2990005fe2611b63e5122a6bea9699a1d73c4030c7f11b2c4e1cfe541674f77",
    // #57 slice 2 merge-queue reads by dev-server on 2026-11-20 under the owner's standing breaking-change author ...
    "sha256:5e6cbf87fc5f188cc0b7baf0b42f9b86c72229e09937616145eabbbb79c8f48c",
    // #14 context pack limits re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change auth ...
    "sha256:9ba189cc43ffbe02eeddd3a250f68eb0a6fcd143089fa3732b2fdf597d4085a9",
    // #448 S3-S6 write set, limits, undo and read set re-bind by dev-server on 2026-11-20 under the owner's stand ...
    "sha256:4b34d06824ea03e2862a772e2f7f1c56f85fc63037820b671eeba8b490a42d3e",
    // #445 pin re-bind by dev-web on 2026-11-20 under the owner's standing breaking-change authorization (2026-10 ...
    "sha256:766a91a3406a6ef488de878590269f396d6b646fb70be95418e27e01a7071c2c",
    // #44 evaluation batches re-bind by dev-server on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:01305743634c3447fe91302c0a64559bbcd7503cb16ec7a76eeb1cff3f878713",
    // #445 Library under Files re-bind by dev-web on 2026-11-20 under the owner's standing breaking-change author ...
    "sha256:fdb9ae6084d1d4db3514b3596518187e565c6c128e770507f105f676b33e84e4",
    // #46 development metrics re-bind by dev-server on 2026-11-20 under the owner's standing breaking-change auth ...
    "sha256:f204f40485b2c391f018f947955664f5e1d9315c7dd5838cd8785bd12ead618d",
    // #19 private previews re-bind by dev-agx3 on 2026-11-20 under the owner's standing breaking-change authoriza ...
    "sha256:7173fd9bec99984de1ef3b84f3b010c1fd28eb98a6776b08fbc4e19bc22908a3",
    // #46 development metrics re-bind by dev-server on 2026-11-20 under the owner's standing breaking-change auth ...
    "sha256:69c0243b9bd49da8b9278b63702507e0bdaac7fd701731cd4ec39ed1372ab67a",
    // #400 S2 plan admission re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change au ...
    "sha256:5f21fc22924aa26340da277a3d286d70b5517b8bde6fb02c1e53b453a917491e",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:e57de0de36c4f5a4aea4e34f5c1bffcd3c9ab0ea5823cd8137a28bafb2f24154",
    // #400 S2 plan admission re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change au ...
    "sha256:8f13900a664e97c69caa28ca9c2d4855d57374d7e8db6a0c5d37721d9603a819",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:68f8ed103f00f5939c295ca6fcdff4841ce299aa7adcbd10581d3a765d89d59a",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:c2c9891d5d6ddcc2922c2874222e3d3d0b214119102017d39890e121da2df574",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:1e96091b9990086d17c09e0bae292465d0f9ce34f5b698b29d9fceb229246276",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:fb10887d4b159377b43b00903e72e8942c1804bb621ee75e18d5a3d40487193e",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:52694c6c5c85601fc23bab0a2989c1d8cb4d422e0d44a7a73af72447e6c1ee70",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:28b92c05eb6628790f55b608b89bda867f863b3476c3acf0e11e6aa5c9793eb2",
    // #72 live updates re-bind by dev-bugfix on 2026-11-20 under the owner's standing breaking-change authorizati ...
    "sha256:4bbd1def5f3a695bbb5f56ab36ef532ae64f6e9b501575f15d5f89167ccd0c9f",
    // #72 memory current-revision projection re-bind by dev-bugfix on 2026-11-20 under the owner's standing break ...
    "sha256:c8c14f83cd6c0e6aa55afeb28d0ed880dbd695ca3cc4ec81491fce79f9bb3c96",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:f61c0f4a77facec344684ffb9915710f8ea65201a8c67b62bbef25382a56b7c3",
    // #72 memory current-revision projection re-bind by dev-bugfix on 2026-11-20 under the owner's standing break ...
    "sha256:7d9b85a83e5f5a41393e5e6dcc407866073723de501b560c7518c019ba25c14e",
    // #72 memory current-revision projection re-bind by dev-bugfix on 2026-11-20 under the owner's standing break ...
    "sha256:0fb3b25cf12e177a1109c01437a66d54d4b52f7353c5b5bfa3715e2950ffef89",
    // #72 memory current-revision projection re-bind by dev-bugfix on 2026-11-20 under the owner's standing break ...
    "sha256:8b08cad643d87da63e23c5231fbad0dd44f45ae2fa14161439db45e37e6bc75b",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:465b0eac418d01b44c8e533f81a2236c7e9a75bdfc572d13453c4d5f8c531537",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:c5d59d227e19c3f94fe88c3d44873dc135008fd2478ac8d8ad8daa76397130cf",
    // #434 MCP connections re-bind by dev-agx4 on 2026-11-19 under the owner's standing breaking-change authoriza ...
    "sha256:050bbfec6c6d3ccd73991e61264bee8b5d336bfd701d2a73dc9fc1374b2ee3aa",
    // #434 MCP connections re-bind by dev-agx4 on 2026-11-19 under the owner's standing breaking-change authoriza ...
    "sha256:350a67b467395a98dc007935426ca0ec22397a03e33c236f38510f471d3026d3",
    // #57 slice 1 merge from Bakery re-bind by dev-agx1 on 2026-11-20 under the owner's standing breaking-change ...
    "sha256:6afc058c5118d256bd2cc5d538fd805ea1e13f0676bf8676a0b61e4e338fdfc1",
    // #57 slice 1 merge from Bakery re-bind by dev-agx1 on 2026-11-20 under the owner's standing breaking-change ...
    "sha256:468a1fc65fc3b08483d56cf8108a2d8cb76241bab428558a44b78b723a0d8a53",
    // #69 web memberships display name re-bind by dev-web on 2026-11-19 under the owner's standing breaking-chang ...
    "sha256:886e14f144b21807537d0f78ff691ae52afbaaddbca3f481f51201a2e0280926",
    // #69 web memberships display name re-bind by dev-web on 2026-11-19 under the owner's standing breaking-chang ...
    "sha256:7c605d89839ef7b4dedd92feda2afa1c33433e9f03109e821aa4d336b492e8dc",
    // #69 web memberships display name re-bind by dev-web on 2026-11-19 under the owner's standing breaking-chang ...
    "sha256:1d3651ae1239f8f54a3dc7cf7ff3d15dd4427d74ae6c38055011e3448025297b",
    // #69 web memberships display name re-bind by dev-web on 2026-11-19 under the owner's standing breaking-chang ...
    "sha256:bf42491992fc91771fa09e088016f5aa278fd410321433844f342fe80f58b9e1",
    // #69 web memberships display name re-bind by dev-web on 2026-11-19 under the owner's standing breaking-chang ...
    "sha256:d07a0bb613385bd6e7f94c9d25aac4655dd74ea34b6196b1e9f89acb748619d3",
    // #69 ticket preview, ticket link reads and status note re-bind by dev-server on 2026-11-19 under the owner's ...
    "sha256:fde2bf41e3caf11df66620b7a2a88273a0a65d334f02a2ee432fde53c0d59580",
    // #26 probe slice re-bind by dev-agx4 on 2026-11-19 under the owner's standing breaking-change authorization ...
    "sha256:c22cd3f2f4e54fa2a414d3d24c1f9872c04df3eaead7354f46ea1cfaea241c5d",
    "sha256:b0f68836f1e6252ec3d0c1914d16e96d35da033d0a564548be95ffc8f52d10e1",
    // Provider-neutral operation ids: integrationAuth.setup, integrationAuth.authorizationCallback, integrationAu ...
    "sha256:fc5c7bededbed24e8541ca3168cde358c616922447161ade6ee7cec2f39ee429",
    "sha256:fc6128799994a7ec2ab43bc364c1f126b47537717d43b7e6770761889a3a9684",
    "sha256:c2ea1145b2b35476f0f1f55b7034d2e12ad9df0a5ed876f7221e90fe1d5ddd1f",
    // Re-bind by dev-agx2 on 2026-11-18 for PR #638 (#15 slice 1) after folding main b2eb5fcf, under the owner's ...
    "sha256:4cc7f7f231a01ca2973fbc286f4835dbafded08006c964c3efc5bf6aa2151636",
    // Re-bind by dev-agx4 on 2026-11-18 for PR #608 (#408 slice 4) after folding main, under the owner's standing ...
    "sha256:09b09f0f1fac1d0159314e792984f878628b3d34d48218f5793892e72943c4c1",
    // #22 sourced memory contract re-bind by dev-agx2 on 2026-11-18 under the owner's standing breaking-change au ...
    "sha256:622f0d8afe0eec3d53230a4b5ffe7b365ef882e20baf3832dc82ba93e1921077",
    // #22 sourced memory contract re-bind by dev-agx2 on 2026-11-18 under the owner's standing breaking-change au ...
    "sha256:d02b19736a599905534fcb9b8b98f981b8778f5ee24628ee430fb9134c797f8f",
    // #22 sourced memory contract re-bind by dev-agx2 on 2026-11-18 under the owner's standing breaking-change au ...
    "sha256:1eeaffbfef54aad388017ce455d32e39664ecd49bab7436c55abefb986a5f0bb",
    // #22 sourced memory contract re-bind by dev-agx2 on 2026-11-18 under the owner's standing breaking-change au ...
    "sha256:4ebf063b41c7e0de7863086c2e9105541c97b4d6c7a2c26f57bbd1c192de4e14",
    // #35 slice 2b contract re-bind by dev-workflows on 2026-11-18 under the owner's standing breaking-change aut ...
    "sha256:65049b75d0ce9f83d0abc3d3e42405c13de27df0dccadbc2706a677d7f877f5b",
    // #35 slice 2b contract re-bind by dev-workflows on 2026-11-18 under the owner's standing breaking-change aut ...
    "sha256:0ef9bcaa65279e2c611ac87438f9ec7e9b8417274528801e50a0ca66885713ef",
    // #35 / #592 contract re-bind by dev-workflows on 2026-11-18 under the owner's standing breaking-change autho ...
    "sha256:c4f2e0edb6e258b45e83f975b16500b8d9cc45f69d0879d9fb06f236aecce3be",
    // #233 owner-directed split of Members & access, rebind by dev-web on 2026-11-17 under the owner's standing b ...
    "sha256:7e4e457c805485ab1f60b08ce27d39ddab856e952ab3a85e23aafc7c8a24607e",
    // #233 owner-directed split of Members & access, rebind by dev-web on 2026-11-17 under the owner's standing b ...
    "sha256:4c56e576cd84a373f4e2beb0d3d3bfa9f0e4093a3da28b12bbe5c4cb84dc3934",
    // #401 session tool gateway re-bind by dev-server on 2026-11-17 under the owner's standing breaking-change au ...
    "sha256:b46e578adb70220a6bd9d07883733a5a2e0a3ebb2c91284663c4e01657dc025b",
    // #40 contract re-bind by dev-server on 2026-11-16 under the owner's standing breaking-change authorization ( ...
    "sha256:51d027f5eaf15684db3485346558c5842f3f93e44ab1547e0c59ef66c6196c4b",
    // #71 contract re-bind by dev-server on 2026-11-15 under owner's standing breaking-change authorization (2026 ...
    "sha256:1761ce543c2948f552e4f84c2070e726bddc93284b7f15890f2eb48de466075e",
    // #57 contract re-bind by dev-server on 2026-11-15 under owner's standing breaking-change authorization (2026 ...
    "sha256:6bfc1442f25c54b84101fd9cfac91715878bc3d6e4517147188cfa920f92ca58",
    // #65 contract re-bind by dev-server on 2026-11-15 under owner's standing breaking-change authorization (2026 ...
    "sha256:2b7163b6c9e8c02d65232fdf104fec24f063107b9f4411a737cc3cbf2bae388c",
    // #68 contract re-bind by dev-server on 2026-11-15 under owner's standing breaking-change authorization (2026 ...
    "sha256:ac1b07766e7d05e33254a0a07747af2b9112920fd1d540bd544d78c379eaa281",
    // Pre-release breaking change approved against main 937d9281df0044c162749f01962f7b74cbbfb258: AutomationVersi ...
    "sha256:dbe1889d84e59edf1f69da64749e7b604addfe93ea97413c1d34dc40bf167231",
    // #36 contract re-bind by dev-workflows on 2026-11-14 under owner's standing breaking-change authorization (2 ...
    "sha256:139ea14b6964c5354840656bfacffc5447fff97615cb711676b40fc299f972d9",
    // #36 contract re-bind by dev-workflows on 2026-11-14 under owner's standing breaking-change authorization (2 ...
    "sha256:623d6a7faf9f3c60e4e41572b883999bcf864ecabc499d9e2fbfcb49357a34cb",
    // #36 contract re-bind by dev-workflows on 2026-11-14 under owner's standing breaking-change authorization (2 ...
    "sha256:6658f8267455717fb9b29758d3923f1c686e6d02f81ce8ede67bc0db9d52c9a4",
    // #20 contract re-bind by dev-server on 2026-11-14 under owner's standing breaking-change authorization (2026 ...
    "sha256:e97fc71fb0fdf9e1e49f56c8b3efc1ca4faa419017f68b8edc6675596c9e0eae",
    // #68 contract re-bind by dev-server on 2026-11-13 under owner's standing breaking-change authorization (2026 ...
    "sha256:c078bd6d5c6a6da2de8bd282e3509208b0aa436cc0e0f681d477e8047b72989d",
    // #138 contract re-bind by dev-server on 2026-11-11 under owner's standing breaking-change authorization (202 ...
    "sha256:1ed6bad0484976eed09deea818a1a340eab2668f5de555c36169c18d611b01a2",
    // #138 contract re-bind by dev-server on 2026-11-11 under owner's standing breaking-change authorization (202 ...
    "sha256:dc18cc1ed5f027113db82e9883fa59f8d9c8d2c5c710b74886f713f0906bb046",
    // #138 contract re-bind by dev-server on 2026-11-11 under owner's standing breaking-change authorization (202 ...
    "sha256:c348efc564ffa81a7d0666542b97a81ca920e676a1c098a99e6dc79fb7722464",
    // B10.03 (#94) contract re-bind by the Claude builder on 2026-11-10 under the owner's standing breaking-chang ...
    "sha256:bd0e5ba6714874734c1938dcbc1120b3e4a8ebaf6631aaa2c0f4e7cd7dab1694",
    // B10.03 (#94) contract re-bind by the Claude builder on 2026-11-10 under the owner's standing breaking-chang ...
    "sha256:93d63773a5469970d19d17fe4a8f2422a655b73edd8b984d172dfa9f38a08203",
    // Remove the enterprise edition (#543): main 619bcc88cec73b79956b4fa26e47e7f1c5513c74 drops the installation ...
    "sha256:ca7eeb37fa36f97f8835a11cbf65f8a91ae4a19534277c7a294bb6677d6510b9",
    // B10.03 (#94) contract re-bind by the Claude builder on 2026-11-01 under the owner's standing breaking-chang ...
    "sha256:76372a8016c3cdd153ff1308f7a1f0e4b71fac96ffaf4a23d4053e9ebb80fdb7",
    // B10.03 (#94) contract re-bind by the Claude builder on 2026-11-01 under the owner's standing breaking-chang ...
    "sha256:2d18372cc36b196d0f0282a173157709e7cd199b760353482b03337eb10aa065",
    // B10.03 (#94) contract re-bind by the Claude builder on 2026-10-31 under the owner's standing breaking-chang ...
    "sha256:0c071f98ee7288dcd1470d8eea9462df86e806a04f59295215f96e384976ba14",
    // B10.02 (#83) contract re-bind by the Claude orchestrator on 2026-10-31 under the owner's standing breaking- ...
    "sha256:fbc5e1c5877f5c5c082f05e69aea7c11d3ae32b57d9773475932910ec2a97d48",
    // E06 (#100, #143) contract re-bind by the Claude builder on 2026-10-28 under the owner's standing breaking-c ...
    "sha256:1d9e3729892d3fbb160a9dfc87d61a8d6cac7be3daf52738cd9b008e4271ac53",
    // E06 (#100, #143) contract re-bind by the Claude builder on 2026-10-28 under the owner's standing breaking-c ...
    "sha256:710fc37ee626a3490d52ad50e01de1ca59955350e27fc3f70122541474cf92ac",
    // E01.5 (#475, #138) contract re-bind by the Claude orchestrator on 2026-10-27 under the owner's standing bre ...
    "sha256:aa50e96a36b4a59e869b5c0a12df68d8bdbe098cbcb6002a97bcbc15e40bd30f",
    // E01.5 (#475, #138) contract re-bind by the Claude builder on 2026-10-27 under the owner's standing breaking ...
    "sha256:336ae1d04127b6ef149b6b9ee3d23e2bbf9bfa029dc4e8a44e2f67f38bb10478",
    // B09.02 (#481, #60) contract re-bind by the Claude orchestrator on 2026-10-26 under the owner's standing bre ...
    "sha256:7e0a839ba2fc482e14c1764ec3cd48ed3f13daf8581ac7ade3806786f27493a9",
    // B09.02 (#479, #60) contract re-bind by the Claude orchestrator on 2026-10-26 under the owner's standing bre ...
    "sha256:3345e618b68f07b4c9fe812f01fb68ff640b6067835898de182cb7290a881bf9",
    // B07.01 (#437, #51) contract re-bind by the Claude Sonnet worker on 2026-10-22 under the owner's standing br ...
    "sha256:a2cd7086b8ee983e07893c77ab31d1d0993801c247df3b6f8c08f6db1bfd77d8",
    // FS06 (#435) contract re-bind by the Claude Sonnet worker on 2026-10-22 under the owner's standing breaking- ...
    "sha256:353c3d594328f7e1bfdfdfd19e69af5a59ecb9f24965cdf72a01a059c2b08f76",
    // E07 (#417) contract re-bind by the Claude Opus worker on 2026-10-22 under the owner's standing breaking-cha ...
    "sha256:8d6f8348ef7694438cfdcf5a0c1d5ba2fb88714683ea58c244bbc6d407f1aff6",
    // E06 (#415) contract re-bind by the Claude Opus worker on 2026-10-22 under the owner's standing breaking-cha ...
    "sha256:12f827e5d5408adc37131d97995c8c2b15a5401b5e35bb0830ffcdf233f103bf",
    // E06 (#415) contract re-bind by the Claude Opus worker on 2026-10-21 under the owner's standing breaking-cha ...
    "sha256:232a2c5758c59d59d31328ede6680fa0f9d66bd5927c8ea6f82d13d9d8c77c3c",
    // E06 (#415) contract re-bind by the Claude Opus worker on 2026-10-21 under the owner's standing breaking-cha ...
    "sha256:78ee462aaef56f20505b31bded8d75585751303809e557a433485ec2f83b10c9",
    // F7.04 (#403) contract re-bind by the Claude Opus worker on 2026-10-20 under the owner's standing breaking-c ...
    "sha256:68b743e80c5fb9c85c643d74d9385a55bdbd3eff154441ff2d363bcdf2bfc1a4",
    // B08.04j (#402) contract re-bind by the Claude Opus worker on 2026-10-20 under the owner's standing breaking ...
    "sha256:98fd81fd9287c8ad856c73e96dbf27903811cdbe58764f61f73c2ab25987f242",
    // E16 Phase 17 contract re-bind by the c-e16-p17 builder on 2026-10-13 under the owner's standing breaking-ch ...
    "sha256:7e19b404d23529f2a3b14a8f5c18c194aff26a81d41c5519fcfd2a9dc35dc2a1",
    // E16 Phase 14 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:55f636df3722b1a00102270811f8559d26b1fc983cc2b10ec22655a6bcb7a476",
    // E16 Phase 13 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:92d4d9c2af182d0ff6b64ef42e4ea5e5f5b286dd35f8f7bf2fcc2fd99398267f",
    // E16 enforce-live truncation repair: raise EffectiveAccess.capabilities maxItems from 100 to 256 and return ...
    "sha256:d5ef3702fa55af7c433997da1cb98f433417b2a1f0f26486640c8d3c54c5ddb1",
    // E16 Phase 15 re-bind after merging Phase 12 (scoped access tokens), by the c-e16-p15 builder on 2026-10-13 ...
    "sha256:4fc78d2de03e5e376dd79b87c3f189ddca5b3186b786acd34545a18a9511a8ba",
    // E16 Phase 12 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:cc6a65616c808782df86dfd9daef27c8aa6f4222438b6235e0eb64d716e7c7b4",
    // E16 Phase 15 contract re-bind by the c-e16-p15 builder on 2026-10-13 under the owner's standing breaking-ch ...
    "sha256:9a576a3680e40f6172f243f5419f0d73af8e6b752f918863e25b394f46c44521",
    // E16 Phase 15 contract re-bind by the c-e16-p15 builder on 2026-10-13 under the owner's standing breaking-ch ...
    "sha256:e02273ddd925972b33530f085536aa94a9d2654b6f167f758076be8d8bbcc188",
    // E16 Phase 12 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:0f2698701cb30196d67aa170e27651b16baded4bc00b6f1a0bcd9444fd205245",
    // E16 Phase 11 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:770a0d41eb29b5a176911b29a7523cde1e0daea10113cc9c23023b40832004c7",
    // E16 Phase 11 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:5bb840b9dcdbef0eb3f6b8e4955ae1c1f4e351b1e9f4f2e59c9af3b47670cd72",
    // E16 Phase 11 contract re-bind by the Claude Sonnet builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:8f87027aa5c3c8e3f7c1ce56a43de3c53e814e27d5b711025bd6517215a741be",
    // E16 Phase 10 seat friction re-bind by the Phase 10 builder on 2026-10-13 under the owner's standing breakin ...
    "sha256:dee4469890ac830cb229330814505de465e6112912e959a65d0c56684ede3aa1",
    // E16 Phase 8 contract re-bind by the Claude orchestrator on 2026-10-13 under the owner's standing breaking-c ...
    "sha256:c4d6006be3ff3fc414df1491792fc7be6733234bbd0b5649104cf4d230346efe",
    // E16 Phase 7 contract approval written by astra-orch on 2026-10-12 after the independent repaired-source APP ...
    "sha256:a504b9aca55fcf83165e0e7e2ded3a2dd45098fe9902a5e4dc042d60a62f32d6",
    // E16/main integration approval written by astra-orch on 2026-10-12
    "sha256:5e61ef61d01e981d22ed477a987587315d2c66c31f674fd99a95be30493f51a2",
    // E16 phase 5 installation settings, written by astra-orch under the owner's standing 2026-10-09 authorizatio ...
    "sha256:1b1922aa621bbd8e7a12ecc87fd4dc37f894202cc5124bc0826ccbe7dbe99903",
    // Epic E05 (#7) artifacts, bundles and durable session output on main
    "sha256:a6db8a26822842a0f197e755af058505d76d0d3c5b653921e922c2f1dcb2daab",
    // Epic E03 (#5) / FS18 (#151) Phase 7 connected clients, on main after E04 #329
    "sha256:4a9958548e5915a432e627dc9915c0d122f23d43d80d15184c8b95f8d9051b51",
    // Owner-authorized PR #304 integration of the combined #128/#129 task and run contract onto main after #302
    "sha256:978785707cce0b228199da13704c2f05e84078dcd1bd79ba3599e4bbd1757667",
    // Owner-authorized PR #302 integration of exact budget accounting with the #51 action guards
    "sha256:51409633e9d771a2e8c761691aa2e62e6252dc53fee67db9fbc7a94a45aea7a9",
    // Owner-authorized PR #296 integration merges exact pinned-skill-import parent faddf707411e7daa05924082d7a1c0 ...
    "sha256:b3ffca3c7f59ff8a08115a6d1ee524c9871d07a1ce53116c3819512dab8e8d4b",
    // Approved compatibility union for issue 278, bound to both actual merge parents (with the existing b3aaa833b ...
    "sha256:46e470ec654319b74b99873e4238498ce15c56637694bd6dda5cb8de91e91cc2",
    // Owner-authorized issue #286 integration combines reviewed fixed secret identity head 8d7eda92b9f93419daf0bd ...
    "sha256:6c2254faae8fbf5c9b23b6240db42e3ed8868e6626e2328be6a5aa3ccd8b28d3",
    // Owner-authorized child #288 integration combines the independently reviewed immutable agent catalog candida ...
    "sha256:8549b0f4adcd52eda87064d7c2a6536747f375cefbfe8fc1d9df6e28575abf30",
    // This exact canonical union integrates reviewed secret-identity candidate 39a653c529af924e75f2cab9314c6dc31a ...
    "sha256:39bebac9652e364e16640714107e3d9d5849786f00c719be39ca60ab88d08ff6",
    // Integration of the independently approved immutable fixed repository policy from main #287 and the independ ...
    "sha256:2969de3294670cd497d82c862f9b0d5b98282a243df93ad70531f2f6d60287c2",
    // Integration combines reviewed issue #277 parent 6c3b526ced4ebf4bef52c1c4d89bfe76ef4193a3 with current main ...
    "sha256:7f37597e4998fcbe86728fbc927b0e5cd1c7ee1628d66b61be666b0df242db3f",
    // The reviewed main contract migration at compatibility digest sha256:5300a71cd4e6abc6fa55b2932f7859b10aadbe8 ...
    "sha256:c6f7614c7da4c4ca8484f9edd2bbb674c061173ab1436a72f155d36d4739cd4e",
    // Issue #286 adds the first complete code-owned secret.identity.read worker vertical under the approved plann ...
    "sha256:ceb15810df3c1d583df237ccde52b43ebacf26f96aa40324903694ebbf93afa1",
    // The reviewed stack integration adds required applicationId fields to SecretPolicyUpdate and SecretRotation ...
    "sha256:5300a71cd4e6abc6fa55b2932f7859b10aadbe82617918cbf084438b248c64a9",
    // The reviewed stack integration adds required applicationId fields to SecretPolicyUpdate and SecretRotation ...
    "sha256:1a5e741ff89fecd5cb17269e47310f6edb1132c8de681d7069da92e886a0f172",
    // The v1 API has no shipped client application
    "sha256:07570c28bcb1792aae51252985674a668e1a945a71f857577e64f55652d316d2",
    // Integration combines reviewed issue #277 source parent bf962147ca1e536c458fafb0f2f29c932493be52 with main p ...
    "sha256:aebd28ef58a960d7e9da837659e60a32161c68f106add54c4018a6e541be355f",
    // Issue #283 successor extraction applies the previously reviewed shared-conversation delta from exact pre-dr ...
    "sha256:b1f7b4e099a9f48f3c26e181b8403577c183849450562df075e37459f3418b55",
    // PR #274 integrates the independently reviewed shared-conversation slice onto current main and mounts the fi ...
    "sha256:7280b5cdfbbe881b136ec5c5a74e0baf8f92868382f139fe3772c3115b5e6b18",
    // Owner-authorized child #288 integration combines the independently reviewed immutable agent catalog candida ...
    "sha256:23925a33300c5bace9bf0ea5729725c8779c2e6ac70f0a3290aaf2335daff1f2",
    // Owner-authorized PR #299 repair binds the issue #279 generated contract to exact task base d6b410eff3517d3a ...
    "sha256:6bda73092281a4782bdf22990a05724cb6689eb6521e6002ce90c8a3649b68f8",
    // Epic E03 (#5) / FS18 (#151) settings contracts on main
    "sha256:7f121f3dd6d394422c44dbe266e087428464c62344c4a4c38fa568d0fefa008f",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:8245596f161a86ab236363b8837998152825717ab568ad0db92131209088f602",
    // #431 private skills re-bind by dev-workflows on 2026-11-20 under the owner's standing breaking-change autho ...
    "sha256:af74bd29915588674006ef96811da9402432fedb9dcef667c799dd54df482123",
    // #431 private skills re-bind by dev-workflows on 2026-11-19 under the owner's standing breaking-change autho ...
    "sha256:68ac5cc235510ebf89411e981e1797c03b18eb5817a1948fd0d1ac6794122147",
    // #431 private skills re-bind by dev-workflows on 2026-11-19 under the owner's standing breaking-change autho ...
    "sha256:74939f698da35840e7aba037034e0e3452c6e17c35fd0790a3c9a0e37886e3d4",
    // #431 private skills re-bind by dev-workflows on 2026-11-19 under the owner's standing breaking-change autho ...
    "sha256:0af27ea622064da472975b42034ebb6706ba64e6175512437fff8bf75ffe9cfa",
    // #431 private skills re-bind by dev-workflows on 2026-11-19 under the owner's standing breaking-change autho ...
    "sha256:1bb20d3e4b8b522b20bd353fb37d4c1b62b79f41d754036ea28804c650d7a9dc",
    // Displaced by the #74 skill reads rebind onto main fa5a18a8b: #74 skill reads and #858 plugin job relay on m ...
    "sha256:d75ee9478ac85624a6458eeb206391060ed80757d42c7a10fdc5445c18ab03e2",
    // Displaced by the #74 skill reads rebind onto main 83d93c791: #74 skill reads by dev-agx on 2026-11-22 under ...
    "sha256:51ed41d30d35ff3ce2ce1292459ddb9539b4b7974ad1d2b0fbd548e2a4e3aca2",
    // Displaced by the #74 skill reads rebind onto main 1905d2af6: #74 skill reads by dev-agx on 2026-11-22 under ...
    "sha256:4499cdb8be52ec6e2fdd95ca84f15fc8ce3d727a01748ac8cf4f4071b9ba5620",
    // #74 skill reads by dev-agx on 2026-11-22 under the owner's standing breaking-change authorization (2026-10- ...
    "sha256:c76c357c013c89599a608f0293ca6edef5f2c57e80dc9506dd87176ea7504a45",
    // #74 skill reads by dev-agx on 2026-11-22 under the owner's standing breaking-change authorization (2026-10- ...
    "sha256:b8cb3600d0baadf38dedc62a2f370eecea808356d7ff4aaf53eff229faa1fe0e",
  ];
  const options = {
    baseRef: approvedBases[0],
    resolvedBaseRef: approvedBases[0],
    compatibilityDigest: approvedDigest,
  };
  const mutated = structuredClone(transport) as unknown as typeof transport;
  mutated.inputs.ApplicationCreate.fields[1].type = "integer";
  delete (mutated.inputs.ApplicationCreate.fields[1] as { bounds?: unknown })
    .bounds;
  const alteredDigest = generateContracts(mutated).compatibilityDigest;

  assertEquals(migration.targetCompatibilityDigest, approvedDigest);
  assert(alteredDigest !== approvedDigest);
  const [
    reasoningOn9677,
    answersChatOn03a0,
    answersChatOn2b6a,
    secretRotationOn338d,
    restoreReadOn58be,
    answeringOn5166,
    startFreshOn12e8,
    startFreshOnEc4d,
    previewDefaultOn48f9,
    previewKindOn159b,
    storageThumbnailsOn208f,
    spendLimitsOn6631,
    spendLimitsOn5c44,
    spendLimitsOnB720,
    spendLimitsOn4044,
    mcpTaskGrantOn5a81,
    skillReferencesOn761d,
    codingInstructionsOn3c49,
    stepRetryOn7aa2,
    stepRetryOn8f98,
    pullRequestStepOn9a0c,
    loopClockOnB0d8,
    seatMemoryOnC4be,
    seatMemoryOn5db1,
    seatMemoryOn866c,
    seatMemoryOn956e,
    seatMemoryOn74f0,
    seatMemoryOn4f1a,
    seatMemoryOn5578,
    seatMemoryOnMain,
    maySave,
    seatMemory,
    writtenRevise,
    stuckSeat,
    textContent,
    teamLimits,
    beforePersonSeat,
    presetFileState,
    hiddenTarget,
    targetAccept,
    fileChange,
    presetTarget,
    givenFoldersOntoTarget,
    targetOntoUpload,
    uploadOntoDeliver,
    requestLimit,
    searchWhere,
    uploadPublish,
    folderInput,
    catalogKeyRebind,
    catalogKey,
    signingSecret,
    scopeApproval,
    contentPreset,
    repoFree,
    effectRename,
    autoUpdateRebind,
    autoTrigger,
    caseCountOnMain,
    caseCountRebindTwo,
    proposalReadOnMain,
    proposalRead,
    scorerAgentPin,
    draftOriginRead,
    draftOriginReadRebind,
    draftOriginEnumRebind,
    draftOriginRebind,
    rollbackWordingRebind,
    batchRunRebind,
    batchFieldsRebind,
    batchRuleFields,
    comparisonNamesRebind,
    comparisonNames,
    deployLink,
    deliveryTrace,
    mergeEvidence,
    latestRebound,
    rebound,
    newestDisplaced,
    latestDisplaced,
    displaced,
    earlierDisplaced,
    earliestDisplaced,
    olderRebind,
    ...priorApprovals
  ] = migration.priorApprovals;
  assertEquals(
    [
      reasoningOn9677,
      answersChatOn03a0,
      answersChatOn2b6a,
      secretRotationOn338d,
      restoreReadOn58be,
      answeringOn5166,
      startFreshOn12e8,
      startFreshOnEc4d,
      previewDefaultOn48f9,
      previewKindOn159b,
      storageThumbnailsOn208f,
      spendLimitsOn6631,
      spendLimitsOn5c44,
      spendLimitsOnB720,
      spendLimitsOn4044,
      mcpTaskGrantOn5a81,
      skillReferencesOn761d,
      codingInstructionsOn3c49,
      stepRetryOn7aa2,
      stepRetryOn8f98,
      pullRequestStepOn9a0c,
      loopClockOnB0d8,
      seatMemoryOnC4be,
      seatMemoryOn5db1,
      seatMemoryOn866c,
      seatMemoryOn956e,
      seatMemoryOn74f0,
      seatMemoryOn4f1a,
      seatMemoryOn5578,
      seatMemoryOnMain,
      maySave,
      seatMemory,
      writtenRevise,
      stuckSeat,
      textContent,
      teamLimits,
      beforePersonSeat,
      presetFileState,
      hiddenTarget,
      targetAccept,
      fileChange,
      presetTarget,
      givenFoldersOntoTarget,
      targetOntoUpload,
      uploadOntoDeliver,
      requestLimit,
      searchWhere,
      uploadPublish,
      folderInput,
      catalogKeyRebind,
      catalogKey,
      signingSecret,
      scopeApproval,
      contentPreset,
      repoFree,
      effectRename,
      autoUpdateRebind,
      autoTrigger,
      caseCountOnMain,
      caseCountRebindTwo,
      proposalReadOnMain,
      proposalRead,
      scorerAgentPin,
      draftOriginRead,
      draftOriginReadRebind,
      draftOriginEnumRebind,
      draftOriginRebind,
      rollbackWordingRebind,
      batchRunRebind,
      batchFieldsRebind,
      batchRuleFields,
      comparisonNamesRebind,
      comparisonNames,
      deployLink,
      deliveryTrace,
      mergeEvidence,
      latestRebound,
      rebound,
      newestDisplaced,
      latestDisplaced,
      displaced,
      earlierDisplaced,
      earliestDisplaced,
      olderRebind,
    ].map((
      approval,
    ) => [
      approval.fromBaseRefs,
      approval.targetCompatibilityDigest,
    ]),
    [
      [[reasoningOn9677Base], reasoningOn9677Digest],
      [[answersChatOn03a0Base], answersChatOn03a0Digest],
      [[answersChatOn2b6aBase], answersChatOn2b6aDigest],
      [[secretRotationOn338dBase], secretRotationOn338dDigest],
      [[restoreReadOn58beBase], restoreReadOn58beDigest],
      [[answeringOn5166Base], answeringOn5166Digest],
      [[startFreshOn12e8Base], startFreshOn12e8Digest],
      [[startFreshOnEc4dBase], startFreshOnEc4dDigest],
      [[previewDefaultOn48f9Base], previewDefaultOn48f9Digest],
      [[previewKindOn159bBase], previewKindOn159bDigest],
      [[storageThumbnailsOn208fBase], storageThumbnailsOn208fDigest],
      [[spendLimitsOn6631Base], spendLimitsOn6631Digest],
      [[spendLimitsOn5c44Base], spendLimitsOn5c44Digest],
      [[spendLimitsOnB720Base], spendLimitsOnB720Digest],
      [[spendLimitsOn4044Base], spendLimitsOn4044Digest],
      [[mcpTaskGrantOn5a81Base], mcpTaskGrantOn5a81Digest],
      [[skillReferencesOn761dBase], skillReferencesOn761dDigest],
      [[codingInstructionsOn3c49Base], codingInstructionsOn3c49Digest],
      [[stepRetryOn7aa2Base], stepRetryOn7aa2Digest],
      [[stepRetryOn8f98Base], stepRetryOn8f98Digest],
      [[pullRequestStepOn9a0cBase], pullRequestStepOn9a0cDigest],
      [[loopClockOnB0d8Base], loopClockOnB0d8Digest],
      [[seatMemoryOnC4beBase], seatMemoryOnC4beDigest],
      [[seatMemoryOn5db1Base], seatMemoryOn5db1Digest],
      [[seatMemoryOn866cBase], seatMemoryOn866cDigest],
      [[seatMemoryOn956eBase], seatMemoryOn956eDigest],
      [[seatMemoryOn74f0Base], seatMemoryOn74f0Digest],
      [[seatMemoryOn4f1aBase], seatMemoryOn4f1aDigest],
      [[seatMemoryOn5578Base], seatMemoryOn5578Digest],
      [[seatMemoryOnMainBase], seatMemoryOnMainDigest],
      [[maySaveBase], maySaveDigest],
      [[seatMemoryBase], seatMemoryDigest],
      [[writtenReviseBase], writtenReviseDigest],
      [[stuckSeatBase], stuckSeatDigest],
      [[textContentBase], textContentDigest],
      [[teamLimitsBase], teamLimitsDigest],
      [[beforePersonSeatBase], beforePersonSeatDigest],
      [[presetFileStateBase], presetFileStateDigest],
      [[hiddenTargetBase], hiddenTargetDigest],
      [[targetAcceptBase], targetAcceptDigest],
      [[fileChangeBase], fileChangeDigest],
      [[presetTargetBase], presetTargetDigest],
      [[givenFoldersOntoTargetBase], givenFoldersOntoTargetDigest],
      [[targetOntoUploadBase], targetOntoUploadDigest],
      [[uploadOntoDeliverBase], uploadOntoDeliverDigest],
      [[requestLimitBase], requestLimitDigest],
      [[searchWhereBase], searchWhereDigest],
      [[uploadPublishBase], uploadPublishDigest],
      [[folderInputBase], folderInputDigest],
      [[catalogKeyRebindBase], catalogKeyRebindDigest],
      [[catalogKeyBase], catalogKeyDigest],
      [[signingSecretBase], signingSecretDigest],
      [[scopeApprovalBase], scopeApprovalDigest],
      [[contentPresetBase], contentPresetDigest],
      [[repoFreeBase], repoFreeDigest],
      [[effectRenameBase], effectRenameDigest],
      [[autoUpdateRebindBase], autoUpdateRebindDigest],
      [autoTriggerBases, autoTriggerDigest],
      [[caseCountOnMainBase], caseCountOnMainDigest],
      [[caseCountRebindTwoBase], caseCountRebindTwoDigest],
      [[proposalReadOnMainBase], proposalReadOnMainDigest],
      [[proposalReadBase], proposalReadDigest],
      [[scorerAgentPinBase], scorerAgentPinDigest],
      [[draftOriginReadBase], draftOriginReadDigest],
      [[draftOriginReadRebindBase], draftOriginReadRebindDigest],
      [[draftOriginEnumRebindBase], draftOriginEnumRebindDigest],
      [[draftOriginRebindBase], draftOriginRebindDigest],
      [[rollbackWordingRebindBase], rollbackWordingRebindDigest],
      [[batchRunRebindBase], batchRunRebindDigest],
      [[batchFieldsRebindBase], batchFieldsRebindDigest],
      [[batchRuleFieldsBase], batchRuleFieldsDigest],
      [[comparisonNamesRebindBase], comparisonNamesRebindDigest],
      [[comparisonNamesBase], comparisonNamesDigest],
      [[deployLinkBase], deployLinkDigest],
      [[deliveryTraceBase], deliveryTraceDigest],
      [[mergeEvidenceBase], mergeEvidenceDigest],
      [[latestReboundBase], latestReboundDigest],
      [[reboundBase], reboundDigest],
      [[newestDisplacedBase], newestDisplacedDigest],
      [[latestDisplacedBase], newestDisplacedDigest],
      [[displacedBase], displacedDigest],
      [[earlierDisplacedBase], displacedDigest],
      [[earliestDisplacedBase], displacedDigest],
      [[olderRebindBase], olderRebindDigest],
    ],
  );
  assertEquals(
    priorApprovals.map((approval) => approval.targetCompatibilityDigest),
    rejectedPriorDigests,
  );
  for (const approvedBase of approvedBases) {
    assertEquals(
      isApprovedCompatibilityMigration(migration, {
        baseRef: approvedBase,
        resolvedBaseRef: approvedBase,
        compatibilityDigest: approvedDigest,
      }),
      true,
    );
  }
  assertEquals(
    isApprovedCompatibilityMigration(migration, {
      ...options,
      compatibilityDigest: alteredDigest,
    }),
    false,
  );
  assertEquals(
    isApprovedCompatibilityMigration(migration, {
      baseRef: latestDisplacedBase,
      resolvedBaseRef: latestDisplacedBase,
      compatibilityDigest: approvedDigest,
    }),
    false,
  );
  for (
    const compatibilityDigest of new Set(
      rejectedPriorDigests.filter((digest) => digest !== approvedDigest),
    )
  ) {
    assertEquals(
      isApprovedCompatibilityMigration(migration, {
        ...options,
        compatibilityDigest,
      }),
      false,
    );
  }
  assertEquals(
    isApprovedCompatibilityMigration(migration, {
      ...options,
      compatibilityDigest: "sha256:" + "0".repeat(64),
    }),
    false,
  );
  assertEquals(
    isApprovedCompatibilityMigration(migration, {
      ...options,
      baseRef: "a858fcfffea12f7a71b16ad3e5c5a98317423acf",
      resolvedBaseRef: "a858fcfffea12f7a71b16ad3e5c5a98317423acf",
    }),
    false,
  );
});

test("compatibility rail rejects removed actions and fields", () => {
  const current = generateContracts();
  const previous = { ...current, actions: current.actions.slice(1) };
  assertThrows(
    () => assertCompatible(current, previous),
    Error,
    "action removed",
  );
  const changed = {
    ...current,
    openapi: structuredClone(current.openapi) as Record<string, unknown>,
  };
  const schema = (changed.openapi as Record<string, unknown>).components as {
    schemas: Record<string, Record<string, unknown>>;
  };
  const application = schema.schemas.Application;
  const properties = application.properties as Record<string, unknown>;
  delete properties.id;
  assertThrows(
    () => assertCompatible(current, changed),
    Error,
    "field removed",
  );
});

test("compatibility rail rejects a removed nested property map", () => {
  const previous = generateContracts();
  const current = {
    ...previous,
    openapi: structuredClone(previous.openapi) as typeof previous.openapi,
  };
  const schemas = (current.openapi.components as {
    schemas: Record<string, Record<string, unknown>>;
  }).schemas;
  const config = (schemas.AgentVersionCreate.properties as Record<
    string,
    Record<string, unknown>
  >).config;
  delete config.properties;
  assertThrows(
    () => assertCompatible(previous, current),
    Error,
    "property map removed",
  );
});

test("compatibility rail checks path responses and request bodies deeply", () => {
  const current = generateContracts();
  const mutate = (change: (operation: Record<string, unknown>) => void) => {
    const changed = {
      ...current,
      openapi: structuredClone(current.openapi) as typeof current.openapi,
    };
    const operation = (changed.openapi.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >)["/v1/applications"].post;
    change(operation);
    return changed;
  };
  assertThrows(
    () =>
      assertCompatible(
        current,
        mutate((operation) => {
          const responses = operation.responses as Record<string, unknown>;
          delete responses[Object.keys(responses)[0]];
        }),
      ),
    Error,
    "responses",
  );
  assertThrows(
    () =>
      assertCompatible(
        current,
        mutate((operation) => {
          const body = operation.requestBody as Record<string, unknown>;
          const content = body.content as Record<
            string,
            Record<string, unknown>
          >;
          const schema = content["application/json"].schema as Record<
            string,
            unknown
          >;
          schema.$ref = "#/components/schemas/WorkerResult";
        }),
      ),
    Error,
    "requestBody",
  );
  assertThrows(
    () =>
      assertCompatible(
        current,
        mutate((operation) => {
          const response = (operation.responses as Record<string, unknown>)[
            "200"
          ] as Record<string, unknown>;
          const media = (response.content as Record<string, unknown>)[
            "application/json"
          ] as Record<string, unknown>;
          (media.schema as Record<string, unknown>).$ref =
            "#/components/schemas/WorkerResult";
        }),
      ),
    Error,
    "responses.200.content.application/json.schema",
  );
  assertThrows(
    () =>
      assertCompatible(
        current,
        mutate((operation) => {
          delete (operation.requestBody as Record<string, unknown>).content;
        }),
      ),
    Error,
    "requestBody",
  );
});

test("AgentVersionCreate config is strict at runtime", () => {
  const schema = generateContracts().schemas.AgentVersionCreate;
  const valid = {
    revision: 1,
    config: { harness: "codex", allowedCapabilities: ["shell"] },
    digest: "a".repeat(64),
  };
  assert(schema.safeParse(valid).success);
  assert(
    !schema.safeParse({ ...valid, config: { harness: "codex", unknown: true } })
      .success,
  );
  assert(
    !schema.safeParse({
      ...valid,
      config: { harness: "codex", allowedCapabilities: Array(101).fill("x") },
    }).success,
  );
});

test("OpenAPI preserves methods and path parameter schemas", () => {
  const openapi = generateContracts().openapi as {
    paths: Record<
      string,
      Record<string, { parameters?: Array<{ name: string; in: string }> }>
    >;
  };
  const path = openapi.paths["/v1/applications/{id}"];
  assert(
    path.get.parameters?.some((parameter) =>
      parameter.name === "id" && parameter.in === "path"
    ),
  );
  assert(
    path.patch.parameters?.some((parameter) =>
      parameter.name === "id" && parameter.in === "path"
    ),
  );
  assert(openapi.paths["/v1/applications"].get);
  assert(openapi.paths["/v1/applications"].post);
  const generated = generateContracts();
  const claim = generated.openapi.paths as Record<
    string,
    Record<string, { responses: Record<string, unknown> }>
  >;
  assert(claim["/v1/worker/claims"].post.responses["204"]);
  const upload = claim["/v1/worker/attempts/{id}/artifacts"].post;
  assert(upload);
});

test("generated OpenAPI resolves every local reference", () => {
  const openapi = generateContracts().openapi;
  const resolve = (pointer: string): unknown => {
    if (!pointer.startsWith("#/")) return undefined;
    let value: unknown = openapi;
    for (const part of pointer.slice(2).split("/")) {
      if (!value || typeof value !== "object") return undefined;
      const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    if (typeof object.$ref === "string") {
      assert(resolve(object.$ref) !== undefined, object.$ref);
    }
    Object.values(object).forEach(visit);
  };
  visit(openapi);
});
