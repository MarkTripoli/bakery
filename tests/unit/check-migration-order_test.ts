import { assertEquals } from "@std/assert";
import {
  bakeryMigrationVersions,
  findMigrationsAtOrBelowBase,
} from "../../scripts/ci/check-migration-order.ts";

const base = bakeryMigrationVersions([
  "apps/server/src/platform/migrations/0001_platform_bootstrap.sql",
  "apps/server/src/modules/work/migrations/bakery/0396_workflow_edit_proposals.sql",
  "apps/server/src/modules/integrations/migrations/bakery/0394_slack_interaction_receipts.sql",
  "apps/server/src/modules/auth/migrations/better-auth/0900_provider.sql",
  "apps/server/src/modules/work/migrations/bakery/README.md",
]);

Deno.test("only Bakery-ledger migration files count as versions", () => {
  assertEquals(base, [
    "0001_platform_bootstrap",
    "0394_slack_interaction_receipts",
    "0396_workflow_edit_proposals",
  ]);
});

Deno.test("a new migration numbered at or below the base's highest is refused", () => {
  assertEquals(
    findMigrationsAtOrBelowBase(base, [
      ...base,
      "0395_slack_outbound_messages",
      "0396_another_change",
    ]),
    ["0395_slack_outbound_messages", "0396_another_change"],
  );
});

Deno.test("a new migration numbered above the base's highest is accepted", () => {
  assertEquals(
    findMigrationsAtOrBelowBase(base, [...base, "0397_next_change"]),
    [],
  );
  assertEquals(findMigrationsAtOrBelowBase(base, base.slice(0, 1)), []);
});
