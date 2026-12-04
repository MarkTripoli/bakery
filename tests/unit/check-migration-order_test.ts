import { assertEquals } from "@std/assert";
import {
  bakeryMigrationVersions,
  findLateMigrations,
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

const ledgerBase = [
  "apps/server/src/modules/work/migrations/bakery/0420_run_input_folders.sql",
  "apps/server/src/modules/work/migrations/data/0175_workflow_origin_provenance.ts",
  "apps/server/src/modules/auth/migrations/provider/0013_latest_provider.sql",
];

Deno.test("a lower new data migration is refused", () => {
  assertEquals(
    findLateMigrations(ledgerBase, [
      ...ledgerBase,
      "apps/server/src/modules/knowledge/migrations/data/0170_backfill.ts",
    ]),
    [{
      ledger: "data",
      late: ["0170_backfill"],
      highest: "0175_workflow_origin_provenance",
    }],
  );
});

Deno.test("a lower new provider migration is refused", () => {
  assertEquals(
    findLateMigrations(ledgerBase, [
      ...ledgerBase,
      "apps/server/src/modules/auth/migrations/provider/0012_late_column.sql",
    ]),
    [{
      ledger: "provider",
      late: ["0012_late_column"],
      highest: "0013_latest_provider",
    }],
  );
});

Deno.test("higher new data and provider migrations pass", () => {
  assertEquals(
    findLateMigrations(ledgerBase, [
      ...ledgerBase,
      "apps/server/src/modules/work/migrations/data/0176_next_backfill.ts",
      "apps/server/src/modules/auth/migrations/provider/0014_next_column.sql",
    ]),
    [],
  );
});

Deno.test("a new file is compared only against its own ledger's highest", () => {
  assertEquals(
    findLateMigrations(ledgerBase, [
      ...ledgerBase,
      "apps/server/src/modules/work/migrations/data/0200_backfill.ts",
      "apps/server/src/modules/auth/migrations/provider/0100_column.sql",
      "apps/server/src/modules/work/migrations/bakery/0421_next_table.sql",
    ]),
    [],
  );
});
