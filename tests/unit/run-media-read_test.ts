import { assertEquals } from "@std/assert";
import {
  WORKFLOW_PRESETS,
  workflowPresetById,
  type WorkflowPresetDefinition,
} from "../../packages/contracts/src/workflow-presets.ts";
import {
  mediaReadFor,
  mediaStages,
  repeatedItems,
} from "../../apps/server/src/modules/work/run-media-read.ts";

const videoPreset = workflowPresetById("video-factory")!;

const imagePreset: WorkflowPresetDefinition = {
  ...videoPreset,
  slug: "preset:image-factory",
  spec: {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "image-factory",
    description: "Turn a brief into approved images.",
    inputs: {},
    steps: [],
  },
  media: {
    stages: ["prompt", "variants", "approve"],
    stepStages: {
      prompt: "prompt",
      prompt_review: "prompt",
      variants: "variants",
      image: "variants",
      upscale: "variants",
      approve: "approve",
    },
    repeated: { group: "variants", step: "image" },
  },
};

const presets = [...WORKFLOW_PRESETS, imagePreset];

Deno.test("a non-video preset that declares stages is read by the same code, grouped by its own declaration (#442)", () => {
  const media = mediaReadFor("image-factory", presets);
  assertEquals(media, imagePreset.media);
  const steps = [
    { step_key: "prompt", status: "completed" },
    { step_key: "prompt_review", status: "completed" },
    { step_key: "variants", status: "running" },
    { step_key: "variants@2.image", status: "running" },
    { step_key: "variants@1.image", status: "completed" },
    { step_key: "variants@10.image", status: "pending" },
    { step_key: "variants@x.image", status: "completed" },
    { step_key: "scenes@1.clip", status: "failed" },
    { step_key: "script", status: "failed" },
  ];
  assertEquals(mediaStages(media!, steps, false), [
    { key: "prompt", state: "done" },
    { key: "variants", state: "running" },
    { key: "approve", state: "waiting" },
  ]);
  assertEquals(
    repeatedItems(media!, steps).map((item) => [item.number, item.step.status]),
    [[1, "completed"], [2, "running"], [10, "pending"]],
  );
});

Deno.test("the video preset still reads its six stages and its scene clips (#442)", () => {
  const media = mediaReadFor("video-factory", presets)!;
  const steps = [
    { step_key: "script", status: "completed" },
    { step_key: "storyboard", status: "completed" },
    { step_key: "scenes@1.clip", status: "completed" },
    { step_key: "voiceover", status: "failed" },
  ];
  assertEquals(mediaStages(media, steps, true).map((stage) => stage.state), [
    "done",
    "done",
    "done",
    "failed",
    "skipped",
    "skipped",
  ]);
  assertEquals(repeatedItems(media, steps).map((item) => item.number), [1]);
});

Deno.test("a run whose preset declares no stages, or that no preset made, has no media read (#442)", () => {
  assertEquals(mediaReadFor("content-factory", presets), null);
  assertEquals(mediaReadFor("someone-elses-workflow", presets), null);
  assertEquals(mediaReadFor(null, presets), null);
});
