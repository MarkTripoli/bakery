import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import transport from "../../docs/technical-design/transport-schemas.json" with {
  type: "json",
};

type Field = { name: string; bounds?: { maxLength?: number } };

const longFields = Object.entries(
  transport.inputs as unknown as Record<string, { fields?: Field[] }>,
).flatMap(([input, definition]) =>
  (definition.fields ?? []).flatMap((field) =>
    (field.bounds?.maxLength ?? 0) > 65_536
      ? [{ input, field: field.name, maxLength: field.bounds!.maxLength! }]
      : []
  )
);

test("a text field declared longer than 64 KiB accepts its whole declared length (#446)", () => {
  assert(longFields.length > 0);
  for (const { input, field, maxLength } of longFields) {
    const schema = (contractSchemas as unknown as Record<
      string,
      {
        shape: Record<
          string,
          { safeParse(value: string): { success: boolean } }
        >;
      }
    >)[input]!.shape[field]!;
    assertEquals(
      [
        schema.safeParse("a".repeat(maxLength - maxLength % 4)).success,
        schema.safeParse("a".repeat(maxLength + 4)).success,
      ],
      [true, false],
      `${input}.${field}`,
    );
  }
});
