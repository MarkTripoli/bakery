import { assertEquals } from "@std/assert";
import { enrollWorker } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

Deno.test("enrolling a machine with a blank name is refused on the name field", () =>
  withWorkerFixture(async (fixture) => {
    for (const blank of ["", "   "]) {
      const refused = await enrollWorker(fixture, { name: blank });
      assertEquals(refused.status, 422);
      const body = await refused.json() as Record<string, unknown>;
      assertEquals(body.code, "VALIDATION_FAILED");
      assertEquals(body.issues, [{
        path: ["name"],
        message: "Enter a name for this machine.",
        code: "machine_name_blank",
      }]);
    }
  }));
