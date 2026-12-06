export const WALL_CLOCK_EXHAUSTED_OUTCOME = "wall_clock_exhausted";

const UNITS: readonly (readonly [string, number])[] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
];

export function wholeUnitDuration(ms: number): string {
  const unit = UNITS.find(([, size]) => ms % size === 0) ??
    UNITS[UNITS.length - 1];
  const count = Math.max(1, Math.round(ms / unit[1]));
  return `${count} ${unit[0]}${count === 1 ? "" : "s"}`;
}

export function workingTimeStopReason(limitMs: number): string {
  return `The run ran out of working time. It had ${
    wholeUnitDuration(limitMs)
  }, not counting time spent waiting for a person. Start a new run to carry on.`;
}
