import { test } from "node:test";
import { z } from "zod";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  DESIGN_FILE_RULES,
  designFileRule,
  DesignFileRuleSchema,
  isHtmlMediaType,
} from "../../packages/contracts/src/design-files.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { LISTED_ARTIFACT_TYPES } from "../../apps/server/src/modules/knowledge/reads.ts";
import { BUILT_IN_ARTIFACT_KINDS } from "../../packages/contracts/src/artifact-kinds.ts";
import { kindText } from "../../apps/web/src/pages/files/files-state.ts";

function workerArtifactTypes(): readonly string[] {
  const schema = contractSchemas.WorkerArtifact;
  const field = schema instanceof z.ZodObject
    ? schema.shape.artifactType
    : undefined;
  if (!(field instanceof z.ZodEnum)) {
    throw new Error("WorkerArtifact has no artifactType enum");
  }
  return field.options as string[];
}

const KINDS = [
  {
    kind: "mock",
    path: "screens/settings.html",
    artifactType: "design",
    mediaType: "text/html",
  },
  {
    kind: "image",
    path: "settings-1440x900-dark.png",
    artifactType: "image",
    mediaType: "image/png",
  },
  {
    kind: "spec",
    path: "spec.md",
    artifactType: "design",
    mediaType: "text/markdown",
  },
] as const;

for (const expected of KINDS) {
  test(`a ${expected.kind} is published as a ${expected.artifactType} artifact the server accepts, lists and shows`, () => {
    const rule = designFileRule(expected.path);
    assert(rule !== undefined, expected.path);
    assertEquals(DesignFileRuleSchema.parse(rule), {
      kind: expected.kind,
      artifactType: expected.artifactType,
      mediaType: expected.mediaType,
    });
    assert(
      workerArtifactTypes().includes(rule.artifactType),
      "the worker publish route accepts the type",
    );
    assert(
      (LISTED_ARTIFACT_TYPES as readonly string[]).includes(rule.artifactType),
      "the task's artifact list returns the type as itself, never as other",
    );
    assertEquals(
      BUILT_IN_ARTIFACT_KINDS.has(rule.artifactType),
      false,
      "no built-in document rule refuses the bytes",
    );
    const shown = kindText(rule.artifactType, (key) => key);
    assertEquals(shown, `files.kind.artifact.${rule.artifactType}`);
  });
}

test("every image type a design step publishes is an image artifact", () => {
  for (
    const [path, mediaType] of [
      ["a.png", "image/png"],
      ["a.jpg", "image/jpeg"],
      ["a.JPEG", "image/jpeg"],
      ["a.webp", "image/webp"],
    ] as const
  ) {
    assertEquals(designFileRule(path), {
      kind: "image",
      artifactType: "image",
      mediaType,
    });
  }
});

test("a file type a design step does not publish has no rule", () => {
  for (const path of ["styles.css", "app.js", "README", ".md", "x.svg"]) {
    assertEquals(designFileRule(path), undefined, path);
  }
  assertEquals(Object.keys(DESIGN_FILE_RULES).sort(), [
    ".htm",
    ".html",
    ".jpeg",
    ".jpg",
    ".md",
    ".png",
    ".webp",
  ]);
});

test("a mock is recognised by its media type, parameters and case aside", () => {
  assert(isHtmlMediaType("text/html"));
  assert(isHtmlMediaType("Text/HTML; charset=utf-8"));
  assert(!isHtmlMediaType("text/markdown"));
});
