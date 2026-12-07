import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { skillPreviewParts } from "../../apps/web/src/pages/library/skill-preview.ts";

test("front matter shows name, then description, then other fields by key, and the body follows", () => {
  const parts = skillPreviewParts(
    "---\nlicense: MIT\ndescription: Writes notes\nname: notes\n---\n\n# Notes\n\nBody.\n",
  );
  assertEquals(parts.fields.map((field) => field.key), [
    "name",
    "description",
    "license",
  ]);
  assertEquals(parts.body, "# Notes\n\nBody.\n");
});

test("an empty field is not drawn", () => {
  const parts = skillPreviewParts(
    "---\nname: notes\ndescription:\n---\nText\n",
  );
  assertEquals(parts.fields, [{ key: "name", value: "notes" }]);
});

test("a list is joined, and a file without front matter is all body", () => {
  assertEquals(
    skillPreviewParts(
      "---\nname: a\nallowed-tools:\n  - Read\n  - Bash\n---\nx",
    )
      .fields.at(-1),
    { key: "allowed-tools", value: "Read, Bash" },
  );
  assertEquals(skillPreviewParts("# Just text\n"), {
    fields: [],
    body: "# Just text\n",
  });
});

test("front matter that cannot be read shows no summary and still shows the body", () => {
  const parts = skillPreviewParts("---\nname: [broken\n---\nAfter\n");
  assertEquals(parts.fields, []);
  assertEquals(parts.body, "After\n");
});
