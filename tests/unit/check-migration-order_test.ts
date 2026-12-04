import { assertEquals, assertThrows } from "@std/assert";
import {
  bakeryMigrationVersions,
  declaredDataVersion,
  findLateMigrations,
  findMigrationsAtOrBelowBase,
  isMissingBase,
  type ReadSource,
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

function tree(
  paths: readonly string[],
  declared: Record<string, string> = {},
): { paths: readonly string[]; readSource: ReadSource } {
  return {
    paths,
    readSource: (path) => {
      const stem = path.split("/").at(-1)?.replace(/\.ts$/, "") ?? "";
      return Promise.resolve(
        `export default { version: "${declared[path] ?? stem}" };`,
      );
    },
  };
}

Deno.test("a lower new data migration is refused", async () => {
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([
        ...ledgerBase,
        "apps/server/src/modules/knowledge/migrations/data/0170_backfill.ts",
      ]),
    ),
    [{
      kind: "late",
      ledger: "data",
      late: ["0170_backfill"],
      highest: "0175_workflow_origin_provenance",
    }],
  );
});

Deno.test("a lower new provider migration is refused", async () => {
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([
        ...ledgerBase,
        "apps/server/src/modules/auth/migrations/provider/0012_late_column.sql",
      ]),
    ),
    [{
      kind: "late",
      ledger: "provider",
      late: ["0012_late_column"],
      highest: "0013_latest_provider",
    }],
  );
});

Deno.test("higher new data and provider migrations pass", async () => {
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([
        ...ledgerBase,
        "apps/server/src/modules/work/migrations/data/0176_next_backfill.ts",
        "apps/server/src/modules/auth/migrations/provider/0014_next_column.sql",
      ]),
    ),
    [],
  );
});

Deno.test("a new file is compared only against its own ledger's highest", async () => {
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([
        ...ledgerBase,
        "apps/server/src/modules/work/migrations/data/0200_backfill.ts",
        "apps/server/src/modules/auth/migrations/provider/0100_column.sql",
        "apps/server/src/modules/work/migrations/bakery/0421_next_table.sql",
      ]),
    ),
    [],
  );
});

const renamed =
  "apps/server/src/modules/work/migrations/data/0414_renamed_file.ts";

Deno.test("a data migration whose declared version is lower than its file name is refused", async () => {
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([...ledgerBase, renamed], { [renamed]: "0100_old_number" }),
    ),
    [{
      kind: "late",
      ledger: "data",
      late: ["0100_old_number"],
      highest: "0175_workflow_origin_provenance",
    }],
  );
});

Deno.test("a data migration whose declared version is higher than the base passes whatever its file name", async () => {
  const lowName =
    "apps/server/src/modules/work/migrations/data/0100_low_file_name.ts";
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([...ledgerBase, lowName], { [lowName]: "0180_declared_higher" }),
    ),
    [],
  );
});

Deno.test("the base's highest data version is its declared version", async () => {
  const base = "apps/server/src/modules/work/migrations/data/0374_file_name.ts";
  assertEquals(
    await findLateMigrations(
      tree([base], { [base]: "0374_workflow_start_tick_dedupe" }),
      tree([
        base,
        "apps/server/src/modules/work/migrations/data/0374_workflow_aaa.ts",
      ], { [base]: "0374_workflow_start_tick_dedupe" }),
    ),
    [{
      kind: "late",
      ledger: "data",
      late: ["0374_workflow_aaa"],
      highest: "0374_workflow_start_tick_dedupe",
    }],
  );
});

Deno.test("a data migration without a declared version is an error", () => {
  assertThrows(
    () => declaredDataVersion("x.ts", "export default {};"),
    Error,
    "DATA_MIGRATION_VERSION_NOT_DECLARED:x.ts",
  );
});

Deno.test("a new data migration declaring the base's highest version is refused", async () => {
  const copy =
    "apps/server/src/modules/work/migrations/data/0414_same_version.ts";
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([...ledgerBase, copy], {
        [copy]: "0175_workflow_origin_provenance",
      }),
    ),
    [{
      kind: "late",
      ledger: "data",
      late: ["0175_workflow_origin_provenance"],
      highest: "0175_workflow_origin_provenance",
    }, {
      kind: "duplicate",
      ledger: "data",
      duplicates: ["0175_workflow_origin_provenance"],
    }],
  );
});

Deno.test("two new data migrations declaring one version above the base are refused", async () => {
  const first = "apps/server/src/modules/work/migrations/data/0500_first.ts";
  const second = "apps/server/src/modules/mcp/migrations/data/0501_second.ts";
  assertEquals(
    await findLateMigrations(
      tree(ledgerBase),
      tree([...ledgerBase, first, second], {
        [first]: "0500_shared",
        [second]: "0500_shared",
      }),
    ),
    [{ kind: "duplicate", ledger: "data", duplicates: ["0500_shared"] }],
  );
});

Deno.test("a push with no before commit has no base to compare", () => {
  assertEquals(isMissingBase("0000000000000000000000000000000000000000"), true);
  assertEquals(isMissingBase("9e4e3411"), false);
  assertEquals(isMissingBase("origin/main"), false);
});
