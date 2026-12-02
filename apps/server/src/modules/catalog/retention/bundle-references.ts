/**
 * Every reference that can keep a plugin bundle's bytes alive, with the
 * protection class collection reads.
 *
 * The artifact collector has the same table for artifact versions
 * (`knowledge/retention/references.ts`), and its rail asserts that no foreign
 * key to `artifact_versions` reaches a migration unclassified. This is the
 * plugin half of that arrangement: without it a bundle is bytes in the object
 * store that no policy names, which is what "retained state follows policy"
 * was missing for #15.
 *
 * Protection classes, matching the artifact vocabulary:
 *
 * - `active` — the reference keeps the bytes until it is gone. An install is
 *   the whole reason a bundle exists, and a disabled install may be re-enabled,
 *   so a disabled row still pins its version.
 * - `none` — the reference is a pointer that dies with the version and never
 *   keeps bytes alive on its own.
 */
export const pluginBundleReferences = [
  {
    kind: "active-install",
    table: "plugin_installs",
    constraint: "plugin_installs_package_version_fk",
    protection: "active",
    holds: (version: string) =>
      `exists (
        select 1 from bakery.plugin_installs wanted_install
         where wanted_install.organization_id = ${version}.organization_id
           and wanted_install.plugin_version_id = ${version}.id
           and wanted_install.status <> 'uninstalled'
      )`,
  },
  {
    kind: "install-snapshot",
    table: "plugin_install_snapshots",
    constraint: "plugin_install_snapshots_version_fk",
    protection: "active",
    holds: (version: string) =>
      `exists (
        select 1
          from bakery.plugin_install_snapshots wanted_snapshot
          join bakery.plugin_installs snapshot_install
            on snapshot_install.organization_id = wanted_snapshot.organization_id
           and snapshot_install.id = wanted_snapshot.plugin_install_id
         where wanted_snapshot.organization_id = ${version}.organization_id
           and wanted_snapshot.from_plugin_version_id = ${version}.id
           and snapshot_install.status <> 'uninstalled'
      )`,
  },
] as const;

export function pluginBundleStillWanted(version: string): string {
  const installable = `(
      ${version}.published_at is not null
      and exists (
        select 1 from bakery.plugin_packages wanted_package
         where wanted_package.organization_id = ${version}.organization_id
           and wanted_package.id = ${version}.plugin_package_id
           and wanted_package.listing_status <> 'withdrawn'
      )
    )`;
  const held = pluginBundleReferences.map((entry) => entry.holds(version));
  return `(${version}.bundle_purged_at is null and (${
    [installable, ...held].join(" or ")
  }))`;
}

/** Tables whose rows can never keep a bundle alive, named so a reader sees them. */
export const pluginBundleNeutralReferences = [
  {
    kind: "authoring-run",
    table: "plugin_authoring_runs",
    constraint: "plugin_authoring_runs_version_fk",
    protection: "none",
    note:
      "An authoring run (#45) records the version it published as history. The reference is set null when the version goes, so a run never keeps the bytes alive; the install it made does.",
  },
  {
    kind: "authoring-attempt",
    table: "plugin_authoring_attempts",
    constraint: "plugin_authoring_attempts_version_fk",
    protection: "none",
    note:
      "An attempt (#45) names the version it published as evidence only, set null with the version, for the same reason as its run.",
  },
  {
    kind: "install-grant",
    table: "plugin_install_grants",
    constraint: "plugin_install_grants_install_fk",
    protection: "none",
    note:
      "A grant dies with its install (`on delete cascade`), so an install that no longer exists cannot leave a grant behind that names its version.",
  },
  {
    kind: "install-state",
    table: "plugin_state",
    constraint: "plugin_state_install_fk",
    protection: "none",
    note:
      "State rows reference the install, never the version, so retained state cannot outlive the bytes by pointing at them.",
  },
  {
    kind: "install-snapshot-state",
    table: "plugin_install_snapshot_state",
    constraint: "plugin_install_snapshot_state_snapshot_fk",
    protection: "none",
    note:
      "Snapshot state rows reference their snapshot, which carries the version; they never name a version themselves.",
  },
] as const;

/** Whether a foreign key to `plugin_versions` is classified, either way. */
export function isClassifiedPluginVersionForeignKey(
  table: string,
  constraint: string,
): boolean {
  return [...pluginBundleReferences, ...pluginBundleNeutralReferences].some(
    (entry) => entry.table === table && entry.constraint === constraint,
  );
}

/** The protection class collection reads for a classified reference. */
export function pluginBundleProtection(
  table: string,
  constraint: string,
): "active" | "none" | null {
  const entry = [...pluginBundleReferences, ...pluginBundleNeutralReferences]
    .find((candidate) =>
      candidate.table === table && candidate.constraint === constraint
    );
  return entry?.protection ?? null;
}
