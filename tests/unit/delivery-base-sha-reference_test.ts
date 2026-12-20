import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { deliveryFactsFrom } from "../../packages/persistence/src/repository-admission.ts";

test("$delivery.baseSha reads the base commit of the run's pinned repository profile (#2030)", () => {
  const base = "c".repeat(40);
  const facts = deliveryFactsFrom(
    { repositoryProfile: { baseSha: base }, steps: [] },
    {},
  );
  assertEquals(facts.baseSha, base);
});

test("a run with no recorded base commit leaves $delivery.baseSha unresolved (#2030)", () => {
  assertEquals(
    "baseSha" in deliveryFactsFrom({ repositoryProfile: {}, steps: [] }, {}),
    false,
  );
  assertEquals(
    "baseSha" in
      deliveryFactsFrom({ repositoryProfile: { baseSha: "" }, steps: [] }, {}),
    false,
  );
});
