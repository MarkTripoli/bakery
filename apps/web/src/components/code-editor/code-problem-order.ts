export type ProblemDirection = 1 | -1;

export function problemIndexFrom(
  positions: readonly number[],
  head: number,
  direction: ProblemDirection,
): number | null {
  if (positions.length === 0) return null;
  if (direction === 1) {
    const after = positions.findIndex((position) => position > head);
    return after === -1 ? 0 : after;
  }
  const behind = positions.filter((position) => position < head).length;
  return behind === 0 ? positions.length - 1 : behind - 1;
}
