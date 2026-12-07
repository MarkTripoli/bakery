import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  ModelProviderAccountKind,
  providerAccountKindOf,
  providerAccountPlanLabel,
} from "../../packages/persistence/src/machine-readiness.ts";

test("an account signed in with a Bakery-stored key is an API key account; any machine sign-in is a subscription", () => {
  assertEquals(
    providerAccountKindOf("api_secret"),
    ModelProviderAccountKind.ApiKey,
  );
  assertEquals(
    providerAccountKindOf("host_native"),
    ModelProviderAccountKind.Subscription,
  );
  assertEquals(
    providerAccountKindOf("unknown_mode"),
    ModelProviderAccountKind.Subscription,
  );
});

test("a reported plan is kept only as a short single-line label", () => {
  assertEquals(providerAccountPlanLabel("  Max 20x  "), "Max 20x");
  assertEquals(providerAccountPlanLabel("Pro"), "Pro");
  assertEquals(providerAccountPlanLabel("x".repeat(64)), "x".repeat(64));
  assertEquals(providerAccountPlanLabel("x".repeat(65)), null);
  assertEquals(providerAccountPlanLabel("Max\nsk-ant-secret"), null);
  assertEquals(providerAccountPlanLabel("   "), null);
  assertEquals(providerAccountPlanLabel(42), null);
  assertEquals(providerAccountPlanLabel(undefined), null);
});
