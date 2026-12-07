import { test } from "node:test";
import { writeFileSync } from "node:fs";
import process from "node:process";

test("records the compile cache it runs with", () => {
  writeFileSync(
    String(process.env.BAKERY_FIXTURE_OUT),
    process.env.NODE_COMPILE_CACHE ?? "",
  );
});
