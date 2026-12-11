export type Identified = Readonly<{ id: string }>;

export function mergeCursorItems<Item extends Identified>(
  pages: readonly (readonly Item[])[],
): readonly Item[] {
  const seen = new Set<string>();
  const merged: Item[] = [];
  for (const page of pages) {
    for (const item of page) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export type ProfileRevisionState =
  | "legacy-v1"
  | "v2-observation-unavailable";

export function profileRevisionState(
  profile: Readonly<{ config: unknown }>,
): ProfileRevisionState {
  if (
    typeof profile.config === "object" &&
    profile.config !== null &&
    !Array.isArray(profile.config) &&
    "schemaVersion" in profile.config &&
    profile.config.schemaVersion === 1
  ) {
    return "legacy-v1";
  }
  return "v2-observation-unavailable";
}

export type ReadOnlyProfileHistoryRow<
  Profile extends Readonly<
    { id: string; repositoryId: string; config: unknown }
  >,
> = Readonly<{
  profile: Profile;
  active: boolean;
  action: "read-only";
  state: ProfileRevisionState;
}>;
