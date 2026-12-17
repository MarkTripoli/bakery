export type ReferenceKind =
  | "commit"
  | "release"
  | "pullRequest"
  | "issue"
  | "task"
  | "run"
  | "machine"
  | "person";

const SHORT_LENGTH: Readonly<Partial<Record<ReferenceKind, number>>> = {
  commit: 7,
  release: 8,
  task: 8,
  run: 8,
};

export function shortReference(kind: ReferenceKind, value: string): string {
  const length = SHORT_LENGTH[kind];
  return length === undefined ? value : value.slice(0, length);
}
