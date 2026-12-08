import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { machineNameFrom } from "../../apps/server/src/modules/execution/machine-name.ts";

test("a machine name is trimmed and an absent one stays absent", () => {
  assertEquals(machineNameFrom("  build box  "), "build box");
  assertEquals(machineNameFrom(undefined), null);
  assertEquals(machineNameFrom(null), null);
});

test("a name of only spaces is refused as a validation error on name", () => {
  for (const blank of ["", "   ", "\t\n"]) {
    const refused = assertThrows(() => machineNameFrom(blank), StandardError);
    assertEquals(refused.code, "VALIDATION_FAILED");
    assertEquals(refused.params, {
      issues: [{
        path: ["name"],
        code: "machine_name_blank",
        message: "Enter a name for this machine.",
      }],
    });
  }
});
