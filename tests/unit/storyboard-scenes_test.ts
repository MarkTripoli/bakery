import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  DOCUMENT_PHASES_METADATA,
  documentScenes,
  refusesArtifactKindPublication,
  validateArtifactKindDocument,
  withDocumentReadings,
} from "../../packages/contracts/src/artifact-kinds.ts";
import {
  VIDEO_FACTORY_DEFINITION,
  VIDEO_FACTORY_MAX_SCENES,
  VIDEO_FACTORY_STORYBOARD_KIND,
} from "../../packages/contracts/src/video-factory-template.ts";

const encoder = new TextEncoder();
const storyboard = BUILT_IN_ARTIFACT_KINDS.get(VIDEO_FACTORY_STORYBOARD_KIND)!;
const verdict = (text: string) =>
  refusesArtifactKindPublication(
    validateArtifactKindDocument(storyboard, {
      content: encoder.encode(text),
      mediaType: "text/markdown",
      facts: {},
    }),
  );

const TWO_SCENES =
  "# Storyboard\n\n## Scene 1: A loaf rises in a warm oven\nNarration: Bread starts here. 4 s\n\n## Scene 2: Hands slice the crust\nNarration: And ends here. 3 s\n";

test("a storyboard lists one item per numbered scene heading with its title (#442)", () => {
  assertEquals(documentScenes(TWO_SCENES), [
    { number: 1, total: 2, title: "A loaf rises in a warm oven" },
    { number: 2, total: 2, title: "Hands slice the crust" },
  ]);
  assertEquals(
    withDocumentReadings({}, storyboard, encoder.encode(TWO_SCENES))[
      DOCUMENT_PHASES_METADATA
    ],
    documentScenes(TWO_SCENES),
  );
});

test("a storyboard without scene headings, with gaps or over the cap is refused at publish (#442)", () => {
  assert(!verdict(TWO_SCENES));
  assert(verdict("Scene one: a loaf. Scene two: a knife."));
  assert(verdict("## Scene 1: One\n\n## Scene 3: Three\n"));
  const tooMany = Array.from(
    { length: VIDEO_FACTORY_MAX_SCENES + 1 },
    (_, index) => `## Scene ${index + 1}: Shot ${index + 1}\n`,
  ).join("\n");
  assert(verdict(tooMany));
});

test("the scene loop runs over the storyboard's scene list, not over its files (#442)", () => {
  const scenes = (VIDEO_FACTORY_DEFINITION.steps as readonly {
    id: string;
    forEach?: { items: string };
  }[]).find((step) => step.id === "scenes");
  assertEquals(
    scenes?.forEach?.items,
    "$step.storyboard.outputs.storyboard.facts.phases",
  );
});
