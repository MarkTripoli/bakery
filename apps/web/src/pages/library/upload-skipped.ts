import type { MessageKey } from "@bakery/i18n";
import {
  type DraftFile,
  pathProblem,
  SKILL_FILE_NAME_LIMIT,
  SKILL_FILES_LIMIT,
} from "./skill-draft-state.ts";

export type SkippedReason = "taken" | "invalid" | "full" | "tooLong";
export type SkippedGroup = Readonly<{
  reason: SkippedReason;
  names: readonly string[];
}>;
type Translate = (
  key: MessageKey,
  values?: Record<string, string | number>,
) => string;

const REASON_ORDER: readonly SkippedReason[] = [
  "taken",
  "invalid",
  "full",
  "tooLong",
];
const NAMES_SHOWN = 3;
const SENTENCE: Readonly<Record<SkippedReason, MessageKey>> = {
  taken: "library.skills.editor.addFile.notAdded.taken",
  invalid: "library.skills.editor.addFile.notAdded.invalid",
  full: "library.skills.editor.addFile.notAdded.full",
  tooLong: "library.skills.editor.addFile.notAdded.tooLong",
};
const LIMIT: Readonly<Record<SkippedReason, number>> = {
  taken: 0,
  invalid: 0,
  full: SKILL_FILES_LIMIT,
  tooLong: SKILL_FILE_NAME_LIMIT,
};

export function sortPicked(
  files: readonly DraftFile[],
  names: readonly string[],
): Readonly<{ add: readonly number[]; skipped: readonly SkippedGroup[] }> {
  const known: { path: string }[] = files.map(({ path }) => ({ path }));
  const add: number[] = [];
  const refused = new Map<SkippedReason, string[]>();
  for (const [index, name] of names.entries()) {
    const problem = pathProblem(known, name);
    if (problem === null) {
      add.push(index);
      known.push({ path: name });
      continue;
    }
    const reason = problem === "empty" ? "invalid" : problem;
    refused.set(reason, [...refused.get(reason) ?? [], name]);
  }
  return {
    add,
    skipped: REASON_ORDER.flatMap((reason) => {
      const listed = refused.get(reason);
      return listed === undefined ? [] : [{ reason, names: listed }];
    }),
  };
}

function shownNames(names: readonly string[], translate: Translate): string {
  const shown = names.slice(0, NAMES_SHOWN).join(", ");
  return names.length <= NAMES_SHOWN ? shown : translate(
    "library.skills.editor.addFile.notAdded.more",
    { names: shown, n: names.length - NAMES_SHOWN },
  );
}

export function skippedLines(
  groups: readonly SkippedGroup[],
  translate: Translate,
): readonly string[] {
  const lines = groups.map(({ reason, names }) =>
    translate(SENTENCE[reason], {
      names: shownNames(names, translate),
      limit: LIMIT[reason],
    })
  );
  const count = groups.reduce((sum, { names }) => sum + names.length, 0);
  return groups.length < 2 ? lines : [
    translate("library.skills.editor.addFile.notAdded.count", { count }),
    ...lines,
  ];
}
