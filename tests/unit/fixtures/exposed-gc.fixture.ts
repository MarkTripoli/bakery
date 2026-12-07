import { writeFileSync } from "node:fs";
import process from "node:process";

Deno.test("the test process reports its gc hook", () => {
  writeFileSync(
    process.env.BAKERY_FIXTURE_OUT!,
    typeof (globalThis as { gc?: () => void }).gc,
  );
});
