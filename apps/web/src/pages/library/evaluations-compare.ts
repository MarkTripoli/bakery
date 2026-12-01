import type {
  EvaluationBatch,
  EvaluationComparison,
  EvaluationResultState,
} from "../../api/client.ts";
import { candidatePin, isLiveRun, type Words } from "./evaluations-state.ts";

export type CompareGroupId =
  | "nowFailing"
  | "nowPassing"
  | "notMeasured"
  | "stillFailing"
  | "passingBoth";

export const COMPARE_GROUPS: readonly CompareGroupId[] = [
  "nowFailing",
  "nowPassing",
  "notMeasured",
  "stillFailing",
  "passingBoth",
];

export const CLOSED_COMPARE_GROUPS: ReadonlySet<CompareGroupId> = new Set([
  "stillFailing",
  "passingBoth",
]);

export const COMPARE_PAGE_SIZE = 10;

export type CompareRow = EvaluationComparison["cases"][number];

export type ComparePair = {
  readonly caseId: string;
  readonly scorerId: string;
};

const isMeasuredState = (state: EvaluationResultState): boolean =>
  state === "passed" || state === "failed";

export function compareGroupOf(
  left: EvaluationResultState,
  right: EvaluationResultState,
): CompareGroupId {
  if (!isMeasuredState(left) || !isMeasuredState(right)) return "notMeasured";
  if (left === "passed") {
    return right === "passed" ? "passingBoth" : "nowFailing";
  }
  return right === "passed" ? "nowPassing" : "stillFailing";
}

export function groupCompareRows(
  rows: readonly CompareRow[],
): Readonly<Record<CompareGroupId, readonly CompareRow[]>> {
  const groups: Record<CompareGroupId, CompareRow[]> = {
    nowFailing: [],
    nowPassing: [],
    notMeasured: [],
    stillFailing: [],
    passingBoth: [],
  };
  for (const row of rows) groups[compareGroupOf(row.left, row.right)].push(row);
  return groups;
}

export type CompareSide = {
  readonly rate: number | null;
  readonly measured: number;
  readonly total: number;
};

export type CompareChange =
  | { readonly kind: "unavailable" }
  | { readonly kind: "same" }
  | {
    readonly kind: "up" | "down";
    readonly points: number;
  };

export type CompareMeasure = {
  readonly scorerId: string;
  readonly left: CompareSide;
  readonly right: CompareSide;
  readonly change: CompareChange;
};

export function percentOf(rate: number): number {
  const rounded = Math.round(rate * 100);
  if (rounded >= 100 && rate < 1) return 99;
  if (rounded <= 0 && rate > 0) return 1;
  return rounded;
}

function changeOf(
  change: number | null,
  left: number | null,
  right: number | null,
): CompareChange {
  if (change === null || left === null || right === null) {
    return { kind: "unavailable" };
  }
  const points = percentOf(right) - percentOf(left);
  if (points === 0) return { kind: "same" };
  return { kind: points > 0 ? "up" : "down", points: Math.abs(points) };
}

export function compareMeasures(
  comparison: Pick<
    EvaluationComparison,
    "measures" | "cases" | "onlyLeft" | "onlyRight"
  >,
): CompareMeasure[] {
  const totalOf = (
    scorerId: string,
    paired: number,
    unpaired: readonly ComparePair[],
  ) => paired + unpaired.filter((pair) => pair.scorerId === scorerId).length;
  return comparison.measures.map((measure) => {
    const paired = comparison.cases.filter((row) =>
      row.scorerId === measure.scorerId
    ).length;
    return {
      scorerId: measure.scorerId,
      left: {
        rate: measure.left.passRate,
        measured: measure.left.cases,
        total: totalOf(measure.scorerId, paired, comparison.onlyLeft),
      },
      right: {
        rate: measure.right.passRate,
        measured: measure.right.cases,
        total: totalOf(measure.scorerId, paired, comparison.onlyRight),
      },
      change: changeOf(
        measure.change,
        measure.left.passRate,
        measure.right.passRate,
      ),
    };
  });
}

export function sharedCaseCount(
  comparison: Pick<EvaluationComparison, "cases">,
): number {
  return new Set(comparison.cases.map((row) => row.caseId)).size;
}

export type CompareTitle =
  | {
    readonly kind: "same";
    readonly name: string;
    readonly left: number;
    readonly right: number;
  }
  | { readonly kind: "two"; readonly left: Words; readonly right: Words };

export type ComparedRun = Pick<
  EvaluationBatch,
  "candidate" | "candidateDefinition"
>;

function sameThing(left: ComparedRun, right: ComparedRun): boolean {
  const a = left.candidateDefinition;
  const b = right.candidateDefinition;
  return a !== null && b !== null && a.name !== null &&
    a.definitionId === b.definitionId &&
    candidatePin(left.candidate).version !== null &&
    candidatePin(right.candidate).version !== null;
}

export function compareTitle(
  left: ComparedRun,
  right: ComparedRun,
  nameOf: (run: ComparedRun) => Words,
): CompareTitle {
  const name = left.candidateDefinition?.name ?? null;
  const leftVersion = candidatePin(left.candidate).version;
  const rightVersion = candidatePin(right.candidate).version;
  if (
    sameThing(left, right) && name !== null && leftVersion !== null &&
    rightVersion !== null
  ) {
    return { kind: "same", name, left: leftVersion, right: rightVersion };
  }
  return { kind: "two", left: nameOf(left), right: nameOf(right) };
}

export function compareSideVersion(
  left: ComparedRun,
  right: ComparedRun,
  side: "left" | "right",
): number | null {
  if (!sameThing(left, right)) return null;
  return candidatePin((side === "left" ? left : right).candidate).version;
}

export type CompareRefusal =
  | "different_dataset"
  | "different_case_revision"
  | "different_scorer_version";

export function compareRefusal(
  comparison: Pick<EvaluationComparison, "compatible" | "reason">,
): CompareRefusal | null {
  if (comparison.compatible) return null;
  return comparison.reason ?? "different_dataset";
}

export function liveSides(
  left: Pick<EvaluationBatch, "state"> | undefined,
  right: Pick<EvaluationBatch, "state"> | undefined,
): readonly ("left" | "right")[] {
  return [
    ...(left !== undefined && isLiveRun(left) ? (["left"] as const) : []),
    ...(right !== undefined && isLiveRun(right) ? (["right"] as const) : []),
  ];
}

export type PickerRun = Pick<
  EvaluationBatch,
  "id" | "datasetDigest" | "createdAt"
>;

export function pickerSections<Run extends PickerRun>(
  current: PickerRun,
  runs: readonly Run[],
): { readonly sameSet: Run[]; readonly otherSet: Run[] } {
  const others = runs.filter((run) => run.id !== current.id);
  return {
    sameSet: others.filter((run) =>
      run.datasetDigest === current.datasetDigest
    ),
    otherSet: others.filter((run) =>
      run.datasetDigest !== current.datasetDigest
    ),
  };
}

export function olderFirst(
  current: Pick<EvaluationBatch, "id" | "createdAt">,
  chosen: Pick<EvaluationBatch, "id" | "createdAt">,
): { readonly id: string; readonly other: string } {
  return chosen.createdAt < current.createdAt
    ? { id: chosen.id, other: current.id }
    : { id: current.id, other: chosen.id };
}

export function caseNames(
  results: readonly { readonly caseId: string; readonly caseName: string }[],
): ReadonlyMap<string, string> {
  return new Map(results.map((result) => [result.caseId, result.caseName]));
}
