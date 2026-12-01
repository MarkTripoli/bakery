import { assertEquals } from "@std/assert";
import {
  MODEL_SCORER_RUBRIC_MAX_LENGTH,
  ModelScorerConfig,
} from "@bakery/contracts/model-scorer-config";

const PINNED = Object.freeze({
  harness: "codex",
  model: "gpt-6.2-sol",
  rubric: "Score 1 when the answer is correct.",
  passThreshold: 0.75,
});

Deno.test("a model scorer config pins a harness, a model, a rubric and a pass score", () => {
  assertEquals(ModelScorerConfig.parse(PINNED), PINNED);
  for (const passThreshold of [0, 1]) {
    assertEquals(
      ModelScorerConfig.safeParse({ ...PINNED, passThreshold }).success,
      true,
    );
  }
});

Deno.test("a model scorer config refuses a missing pin, a server call, a key and a score out of range", () => {
  const refused = [
    {},
    { ...PINNED, harness: "server" },
    { ...PINNED, model: "  " },
    { ...PINNED, rubric: "" },
    { ...PINNED, rubric: "x".repeat(MODEL_SCORER_RUBRIC_MAX_LENGTH + 1) },
    { ...PINNED, passThreshold: -0.1 },
    { ...PINNED, passThreshold: 1.01 },
    { ...PINNED, apiKey: "sk-test" },
    { harness: PINNED.harness, model: PINNED.model, rubric: PINNED.rubric },
  ];
  for (const config of refused) {
    assertEquals(
      ModelScorerConfig.safeParse(config).success,
      false,
      JSON.stringify(config).slice(0, 80),
    );
  }
});
