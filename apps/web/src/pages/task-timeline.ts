import {
  ROUTE_LIMIT_FAULT_CODES,
  type RouteStuckCause,
  routeStuckCause,
} from "@bakery/contracts/route-stuck";
import type { Translator } from "@bakery/i18n";
import { PublishRefusalCodeSchema } from "@bakery/contracts/publish-refusals";
import type { RunStepListResponse } from "../api/client.ts";
import { capitalized, stepName } from "./task-step-approval/model.ts";

type RunStep = RunStepListResponse["items"][number];

/**
 * A timeline row as RunTimeline in @bakery/ui reads it. Declared here, as plain
 * strings, so this module loads without the UI package and its styles (a unit
 * test imports it). TaskRunSection hands the rows to RunTimeline, so the
 * compiler checks they still fit.
 */
export type TimelineRow = {
  description?: string;
  phaseTitle?: string;
  gateNote?: string;
  turnNote?: string;
  id: string;
  status?:
    | "queued"
    | "active"
    | "waiting"
    | "failed"
    | "complete"
    | "canceled"
    | "skipped"
    | "blocked";
  scope?: "step" | "run" | "control";
  reason?: string;
  time?: string;
  /** The time as the person reads it; `time` stays the machine value. */
  timeLabel?: string;
  title: string;
};

/** The deterministic worker fault when no coding harness is installed. */
export const HARNESS_UNAVAILABLE_CODE = "DETERMINISTIC_EVIDENCE_UNAVAILABLE";

const STEP_STATUS: Record<
  RunStep["status"],
  NonNullable<TimelineRow["status"]>
> = {
  pending: "queued",
  running: "active",
  waiting: "waiting",
  completed: "complete",
  failed: "failed",
  skipped: "skipped",
  canceled: "canceled",
  needs_human: "blocked",
};

const KNOWN_STEPS = {
  brief: "tasks.timeline.step.brief",
  implement: "tasks.timeline.step.implement",
  "plan_size.stop_before_building": "tasks.timeline.step.onePhaseCheck",
  "outline_review_verdict.stop_on_outline_review":
    "tasks.timeline.step.outlineReviewCheck",
  "plan_review_verdict.stop_on_plan_review":
    "tasks.timeline.step.planReviewCheck",
} as const;

const LOOPED_STEP_KEY = /^.*@(\d+)\.(.+)$/;

export function loopedStep(
  stepKey: string,
): { leaf: string; pass: number } | null {
  const match = LOOPED_STEP_KEY.exec(stepKey);
  return match === null ? null : { pass: Number(match[1]), leaf: match[2]! };
}

type StepPass = NonNullable<RunStep["passes"]>[number];

export type PlacedStep = {
  stepKey: string;
  passes?: readonly StepPass[];
  review?: RunStep["review"];
};

export function unplacedStepTitle(t: Translator, stepKey: string): string {
  const known = KNOWN_STEPS[stepKey as keyof typeof KNOWN_STEPS];
  return known ? t(known) : capitalized(stepName(stepKey));
}

function passTitle(
  t: Translator,
  title: string,
  { loop, pass, phase, deciding }: StepPass,
): string {
  if (phase !== undefined) {
    return t("tasks.run.step.phase", {
      step: title,
      number: phase.number,
      total: phase.total,
    });
  }
  if (loop === "forEach") {
    return t("tasks.run.step.item", { step: title, item: pass });
  }
  if (loop === "repeat") {
    return t("tasks.run.step.round", { step: title, round: pass });
  }
  return deciding
    ? t("tasks.run.step.decides", { seat: title })
    : t("tasks.run.step.turn", { seat: title, turn: pass });
}

export function stepTitle(
  t: Translator,
  step: PlacedStep,
  roundShownBeside = false,
): string {
  const looped = loopedStep(step.stepKey);
  if (looped === null) return unplacedStepTitle(t, step.stepKey);
  const title = unplacedStepTitle(t, looped.leaf);
  if (step.passes !== undefined && step.passes.length > 0) {
    const phases = step.passes.filter((pass) => pass.phase !== undefined);
    const reviewRound = step.review?.phaseRound?.round;
    const others = step.passes.filter((pass) =>
      pass.phase === undefined &&
      (reviewRound === undefined || pass.loop !== "repeat")
    );
    const name = [...phases, ...[...others].reverse()].reduce(
      (inner, pass) => passTitle(t, inner, pass),
      title,
    );
    return reviewRound === undefined || roundShownBeside
      ? name
      : t("tasks.run.step.review", { step: name, review: reviewRound });
  }
  return looped.pass === 0
    ? title
    : t("tasks.run.step.numbered", { step: title, number: looped.pass });
}

function gateNoteOf(
  t: Translator,
  step: Pick<RunStep, "stepKey" | "passes">,
): string | undefined {
  const gated = step.passes?.find((pass) => pass.gatedFor !== undefined);
  const looped = loopedStep(step.stepKey);
  return gated?.gatedFor === undefined || looped === null ? undefined : t(
    "tasks.run.step.sentFirst",
    {
      seat: unplacedStepTitle(t, looped.leaf),
      to: gated.gatedForExit === true
        ? gated.gatedFor
        : unplacedStepTitle(t, gated.gatedFor),
    },
  );
}

function phaseOf(step: Pick<RunStep, "passes">) {
  return step.passes?.find((pass) => pass.phase !== undefined)?.phase;
}

export function stepTitleAmong(
  t: Translator,
  steps: readonly PlacedStep[],
  stepKey: string,
): string {
  return stepTitle(
    t,
    steps.find((step) => step.stepKey === stepKey) ?? { stepKey },
  );
}

export function stepPhrase(t: Translator, step: PlacedStep): string {
  return loopedStep(step.stepKey) === null
    ? stepName(step.stepKey)
    : stepTitle(t, step);
}

export function repeatedStepKeys(
  steps: readonly Pick<RunStep, "stepKey">[],
): ReadonlySet<string> {
  const keys = steps.map((step) => step.stepKey);
  return new Set(keys.filter((key, index) => keys.indexOf(key) !== index));
}

export function passName(
  t: Translator,
  name: string,
  step: Pick<RunStep, "stepKey" | "iteration">,
  repeated: ReadonlySet<string>,
): string {
  return repeated.has(step.stepKey)
    ? t("tasks.run.step.pass", { step: name, pass: step.iteration + 1 })
    : name;
}

export function stepLabels(
  t: Translator,
  steps: readonly (
    & Pick<RunStep, "id" | "stepKey" | "iteration">
    & Partial<Pick<RunStep, "passes" | "review">>
  )[],
  roundShownBeside = false,
): ReadonlyMap<string, string> {
  const repeated = repeatedStepKeys(steps);
  return new Map(steps.map((step) => [
    step.id,
    passName(t, stepTitle(t, step, roundShownBeside), step, repeated),
  ]));
}

export function durationText(t: Translator, milliseconds: number): string {
  if (milliseconds < 1000) return t("tasks.run.duration.instant");
  const seconds = Math.round(milliseconds / 1000);
  return seconds < 60
    ? t("tasks.run.duration.seconds", { seconds })
    : t("tasks.run.duration.minutes", {
      minutes: Math.floor(seconds / 60),
      seconds: seconds % 60,
    });
}

/** True when the server recorded the missing-harness fault on this step. */
export function hasHarnessFault(step: Pick<RunStep, "error">): boolean {
  return step.error !== null && step.error !== undefined &&
    JSON.stringify(step.error).includes(HARNESS_UNAVAILABLE_CODE);
}

const BUDGET_CAP_CODES: readonly string[] = [
  "BUDGET_CAP_EXCEEDED",
  "PLAN_BUDGET_CAP_EXCEEDED",
];
const BUDGET_UNAVAILABLE_CODES: readonly string[] = [
  "BUDGET_POLICY_UNAVAILABLE",
  "BUDGET_POLICY_INVALID",
  "BUDGET_PRICING_UNAVAILABLE",
  "BILLING_CONFIGURATION_MISSING",
];

/** The copy key for a step the server failed at budget admission, if any. */
export function budgetFaultReason(
  step: Pick<RunStep, "error">,
):
  | "tasks.timeline.budgetCapExceeded"
  | "tasks.timeline.budgetUnavailable"
  | undefined {
  const code = (step.error as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string") return undefined;
  if (BUDGET_CAP_CODES.includes(code)) {
    return "tasks.timeline.budgetCapExceeded";
  }
  return BUDGET_UNAVAILABLE_CODES.includes(code)
    ? "tasks.timeline.budgetUnavailable"
    : undefined;
}

type Dated = Readonly<{ time?: string }>;

export function mergeByTime<Step extends Dated, Extra extends Dated>(
  steps: readonly Step[],
  extras: readonly Extra[],
): (Step | Extra)[] {
  const waiting = [...extras].sort((a, b) =>
    (a.time ?? "").localeCompare(b.time ?? "")
  );
  const merged: (Step | Extra)[] = [];
  for (const step of steps) {
    while (
      waiting.length > 0 &&
      (waiting[0].time ?? "").localeCompare(step.time ?? "") < 0
    ) merged.push(waiting.shift()!);
    merged.push(step);
  }
  return [...merged, ...waiting];
}

export function publishRefusal(
  step: Pick<RunStep, "error">,
): string | undefined {
  const error = step.error as
    | { code?: unknown; message?: unknown }
    | null
    | undefined;
  return PublishRefusalCodeSchema.safeParse(error?.code).success &&
      typeof error?.message === "string"
    ? error.message
    : undefined;
}

const WORKER_FILE_NAME = /^freeform-[0-9a-f-]{36}-\d+\.md$/;

export function artifactPaneTitle(
  pane: Readonly<{ draftLabel?: string; name?: string; stepName?: string }>,
): string | undefined {
  if (pane.draftLabel !== undefined) return pane.draftLabel;
  return pane.name === undefined || WORKER_FILE_NAME.test(pane.name)
    ? pane.stepName
    : pane.name;
}

const TRANSCRIPT_NAME = /^output-transcript\//;
const BRIEF_NAME = /^task-brief-.+\.json$/;

export function runArtifactsInStepOrder<
  Artifact extends Readonly<{ name: string; createdAt: string }>,
>(artifacts: readonly Artifact[]): Artifact[] {
  const ordered = artifacts.filter((artifact) =>
    !TRANSCRIPT_NAME.test(artifact.name)
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const newestBrief = ordered.filter((artifact) =>
    BRIEF_NAME.test(artifact.name)
  ).at(-1);
  return ordered.filter((artifact) =>
    !BRIEF_NAME.test(artifact.name) || artifact === newestBrief
  );
}

export type RunArtifactCard = Readonly<{
  hidden: boolean;
  name: string | undefined;
  published: boolean;
}>;

export function runArtifactCard(
  artifact: Readonly<{ name: string }>,
  version:
    | Readonly<{ runStepId: string | null; metadata?: unknown }>
    | undefined,
  runs: readonly NamedRunSteps[],
  stepNames:
    | readonly Readonly<{ stepKey: string; label: string }>[]
    | undefined,
): RunArtifactCard {
  if (TRANSCRIPT_NAME.test(artifact.name)) {
    return { hidden: true, name: undefined, published: false };
  }
  const source = (version?.metadata as
    | { publishedFromVersionId?: unknown }
    | null
    | undefined)?.publishedFromVersionId;
  if (typeof source === "string") {
    return { hidden: false, name: artifact.name, published: true };
  }
  return {
    hidden: false,
    name: artifactPaneTitle({
      ...artifactStepTitle(version?.runStepId ?? null, runs, stepNames),
      name: artifact.name,
    }),
    published: false,
  };
}

export type NamedRunSteps = Readonly<{
  steps: readonly Pick<RunStep, "id" | "stepKey">[];
  labels: ReadonlyMap<string, string>;
}>;

export function artifactStepTitle(
  runStepId: string | null,
  runs: readonly NamedRunSteps[],
  drafts: readonly Readonly<{ stepKey: string; label: string }>[] | undefined,
): { draftLabel: string | undefined; stepName: string | undefined } {
  for (const run of runStepId === null ? [] : runs) {
    const made = run.steps.find((step) => step.id === runStepId);
    if (made === undefined) continue;
    return {
      draftLabel: drafts?.find((draft) => draft.stepKey === made.stepKey)
        ?.label,
      stepName: run.labels.get(made.id),
    };
  }
  return { draftLabel: undefined, stepName: undefined };
}

const LEADING_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+:\s*/;
const TRAILING_CODE = /\s*\([A-Za-z0-9]+_[A-Za-z0-9_]+\)(?=[.!?]?\s*$)/;
const BARE_CODE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;
const RAW_FIELDS = /(?:\s+[a-z][a-z0-9]*(?:_[a-z0-9]+)+=\S*)+\s*$/;
const RETRY_LOG = /\s*api_retry_events=[\s\S]*$/;

function storedFaultText(error: unknown): string | undefined {
  const fault = error as
    | { message?: unknown; detail?: unknown }
    | null
    | undefined;
  if (typeof fault?.message === "string") return fault.message;
  return typeof fault?.detail === "string" ? fault.detail : undefined;
}

export function plainStepReason(
  step: Pick<RunStep, "error">,
): string | undefined {
  const message = storedFaultText(step.error);
  if (message === undefined) return undefined;
  const plain = message.replace(RETRY_LOG, "").replace(RAW_FIELDS, "")
    .replace(LEADING_CODE, "").replace(TRAILING_CODE, "")
    .trim();
  return plain.length === 0 || BARE_CODE.test(plain)
    ? undefined
    : plain.slice(0, 2000);
}

export type EndedRunLine =
  | Readonly<{ kind: "canceled" }>
  | Readonly<{ kind: "seatCapped" }>
  | Readonly<{ kind: "fileCheck"; line: FileCheckLine }>
  | Readonly<{ kind: "reason"; text: string }>
  | Readonly<{ kind: "none" }>;

export function endedRunLine(
  run: Readonly<{ status: "failed" | "canceled"; seatLimitStop: boolean }>,
  steps: readonly Pick<RunStep, "status" | "error">[],
  content: boolean,
): EndedRunLine {
  if (run.status === "canceled") return { kind: "canceled" };
  if (run.seatLimitStop) return { kind: "seatCapped" };
  const line = runFileCheckLine(steps);
  if (line) return { kind: "fileCheck", line };
  const failedStep = content
    ? steps.find((step) => step.status === "failed")
    : undefined;
  const text = failedStep
    ? publishRefusal(failedStep) ?? plainStepReason(failedStep)
    : undefined;
  return text === undefined ? { kind: "none" } : { kind: "reason", text };
}

export function lapsedSignOff<
  Step extends Pick<RunStep, "status" | "error">,
>(runStatus: string | undefined, steps: readonly Step[]): Step | null {
  if (runStatus !== "failed") return null;
  return steps.find((step) =>
    step.status === "failed" && faultCodeOf(step) === "APPROVAL_EXPIRED"
  ) ?? null;
}

const SIGN_OFF_SUBJECT_LINES = {
  "design_signoff.approve": "tasks.stepApproval.outcome.lapsedOn.design",
  "prd_signoff.approve": "tasks.stepApproval.outcome.lapsedOn.requirements",
  "tdd_signoff.approve": "tasks.stepApproval.outcome.lapsedOn.technicalDesign",
} as const;

function planSignOffLine(steps: readonly Pick<RunStep, "stepKey">[]) {
  if (steps.some((step) => step.stepKey === "plan")) {
    return "tasks.stepApproval.outcome.lapsedOn.plan" as const;
  }
  return steps.some((step) => step.stepKey === "outline")
    ? "tasks.stepApproval.outcome.lapsedOn.outline" as const
    : "tasks.stepApproval.outcome.lapsed" as const;
}

export function lapsedSignOffLine(
  t: Translator,
  lapsed: Pick<RunStep, "stepKey">,
  steps: readonly Pick<RunStep, "stepKey">[],
): string {
  if (lapsed.stepKey === "plan_signoff.approve") {
    return t(planSignOffLine(steps));
  }
  return t(
    SIGN_OFF_SUBJECT_LINES[
      lapsed.stepKey as keyof typeof SIGN_OFF_SUBJECT_LINES
    ] ?? "tasks.stepApproval.outcome.lapsed",
  );
}

function faultCodeOf(step: Pick<RunStep, "error">): string {
  const code = (step.error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : "";
}

function reachedSeatLimit(step: Pick<RunStep, "error">): boolean {
  return ROUTE_LIMIT_FAULT_CODES.includes(faultCodeOf(step));
}

function stoppedTurnLine(t: Translator, cause: RouteStuckCause): string {
  return cause === "turns" || cause === "cost" || cause === "time"
    ? t("tasks.run.stuck.limit", { limit: cause })
    : t("tasks.run.stuck.handoff", { reason: cause });
}

export type StuckTurn = Readonly<{
  badge?: string;
  note?: string;
  failure?: string;
}>;

export function stuckTurnOf(t: Translator, step: RunStep): StuckTurn {
  const turn = step.passes?.filter((pass) => pass.loop === "route").at(-1);
  const looped = loopedStep(step.stepKey);
  if (turn === undefined || looped === null) return {};
  const seat = unplacedStepTitle(t, looped.leaf);
  const cause = step.status === "failed"
    ? routeStuckCause(faultCodeOf(step))
    : undefined;
  if (cause !== undefined && turn.ifStuck !== undefined) {
    if (turn.ifStuck === "fail") {
      return {
        badge: t("tasks.run.stuck.badge.stuck"),
        failure: t("tasks.run.stuck.failed", { seat }),
      };
    }
    return turn.ifStuck === "escalate" && turn.escalation !== undefined
      ? {
        badge: t("tasks.run.stuck.badge.stuck"),
        note: t("tasks.run.stuck.again", {
          seat: unplacedStepTitle(t, turn.escalation),
        }),
      }
      : {
        badge: t("tasks.run.stuck.badge.stopped"),
        note: stoppedTurnLine(t, cause),
      };
  }
  if (turn.extraTurn === true) return { note: t("tasks.run.stuck.extraTurn") };
  return turn.stuckSeat === undefined ? {} : {
    note: t("tasks.run.stuck.deciding", {
      seat: unplacedStepTitle(t, turn.stuckSeat),
    }),
  };
}

const FILE_CHECK_LINES = {
  "probe-abandoned": "tasks.timeline.fileCheck.abandoned",
  "bytes-missing": "tasks.timeline.fileCheck.missing",
  "too-large": "tasks.timeline.fileCheck.tooLarge",
  malformed: "tasks.timeline.fileCheck.malformed",
  unreadable: "tasks.timeline.fileCheck.unreadable",
  refused: "tasks.timeline.fileCheck.refused",
} as const;

export type FileCheckLine = Readonly<
  {
    key:
      | typeof FILE_CHECK_LINES[keyof typeof FILE_CHECK_LINES]
      | "tasks.timeline.fileCheck.rule";
    values?: Readonly<{ sentence: string }>;
  }
>;

export function fileCheckLine(
  step: Pick<RunStep, "status" | "error">,
): FileCheckLine | undefined {
  const { fileCheck: check, fileRule: sentence } = (step.error ?? {}) as {
    fileCheck?: unknown;
    fileRule?: unknown;
  };
  if (step.status !== "failed" || typeof check !== "string") return undefined;
  if (typeof sentence === "string") {
    return { key: "tasks.timeline.fileCheck.rule", values: { sentence } };
  }
  return {
    key: Object.hasOwn(FILE_CHECK_LINES, check)
      ? FILE_CHECK_LINES[check as keyof typeof FILE_CHECK_LINES]
      : FILE_CHECK_LINES.refused,
  };
}

export const runFileCheckLine = (
  steps: readonly Pick<RunStep, "status" | "error">[],
): FileCheckLine | undefined =>
  steps.map(fileCheckLine).find((line) => line !== undefined);

export function stepTimelineEvents(
  steps: readonly RunStep[],
  t: Translator,
  /** Steps waiting on a model, by id, with what their row says (#70). */
  waiting: ReadonlyMap<string, string> = new Map(),
  /** How a time reads for the person; without it the record's own text shows. */
  formatTime: (iso: string) => string = (iso) => iso,
  stoppedStepId?: string,
  lapsedStepId?: string,
): TimelineRow[] {
  const labels = stepLabels(t, steps, true);
  return steps.map((step) => {
    const budgetKey = budgetFaultReason(step);
    const fileLine = fileCheckLine(step);
    const waitingText = waiting.get(step.id);
    const stoppedTheRun = step.id === stoppedStepId;
    const stuck = stuckTurnOf(t, step);
    const badgeSays = stuck.badge !== undefined ||
      step.status === "running" && step.review?.phaseRound !== undefined;
    return {
      id: step.id,
      title: labels.get(step.id)!,
      description: waitingText ??
        (stoppedTheRun
          ? t("tasks.run.stopped.step")
          : badgeSays
          ? ""
          : t(`tasks.run.step.${step.status}`)),
      ...(phaseOf(step) === undefined
        ? {}
        : { phaseTitle: phaseOf(step)!.title }),
      ...(gateNoteOf(t, step) === undefined
        ? {}
        : { gateNote: gateNoteOf(t, step)! }),
      ...(stuck.note === undefined ? {} : { turnNote: stuck.note }),
      reason: step.status !== "failed" || step.id === lapsedStepId ||
          stuck.note !== undefined && stuck.badge !== undefined
        ? undefined
        : stuck.failure !== undefined
        ? stuck.failure
        : hasHarnessFault(step)
        ? t("tasks.timeline.stepFault")
        : reachedSeatLimit(step)
        ? t("tasks.timeline.seatCapped")
        : budgetKey
        ? t(budgetKey)
        : fileLine
        ? undefined
        : publishRefusal(step) ?? plainStepReason(step),
      time: step.finishedAt ?? step.startedAt ?? step.createdAt,
      timeLabel: formatTime(
        step.finishedAt ?? step.startedAt ?? step.createdAt,
      ),
      status: waitingText !== undefined
        ? "waiting"
        : stoppedTheRun || stuck.badge !== undefined &&
            stuck.failure === undefined
        ? "blocked"
        : STEP_STATUS[step.status],
    };
  });
}
