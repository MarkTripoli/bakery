import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";

test("outbox constraints validate in a later transaction", async () => {
  const migrationRoot = new URL(
    "../../apps/server/src/modules/work/migrations/bakery/",
    import.meta.url,
  );
  const installation = await readFile(
    new URL("0016_outbox_dispatch_constraints.sql", migrationRoot),
    "utf8",
  );
  const validation = await readFile(
    new URL("0017_outbox_dispatch_constraint_validation.sql", migrationRoot),
    "utf8",
  );

  assertEquals(installation.includes("validate constraint"), false);
  assertEquals(
    validation.trim(),
    "alter table bakery.outbox\n  validate constraint outbox_organization_event_fk;",
  );
});
