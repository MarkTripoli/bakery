import {
  ROUTE_LIMIT_FAULT_CODES,
  type RouteStuckCause,
  routeStuckCause,
} from "@bakery/contracts/route-stuck";
import {
  loopedStep,
  signOffOf,
  stepName,
  type Translator,
  loopedStepTitle,
  presetStepMessage,
  unplacedStepTitle,
} from "@bakery/i18n";
import { PublishRefusalCodeSchema } from "@bakery/contracts/publish-refusals";
import { quotaResetTime } from "@bakery/contracts/quota-reset";
import type { RunStepListResponse } from "../api/client.ts";
import { bakeryReasonKey } from "./step-reason.ts";

type RunStep = RunStepListResponse["items"][number];

export type TimelineRow = {
  description?: string;
  phaseTitle?: string;
  gateNote?: string;
  turnNote?: string;
  switchNote?: string;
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

type StepPass = NonNullable<RunStep["passes"]>[number];

export type PlacedStep = {
  stepKey: string;
  passes?: readonly StepPass[];
  review?: RunStep["review"];
};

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
  const title = loopedStepTitle(t, step.stepKey, looped.leaf);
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
  return presetStepMessage(step.stepKey) === undefined &&
      loopedStep(step.stepKey) === null &&
      signOffOf(step.stepKey) === undefined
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

const QUOTA_FAULT_CODE = "quota_exceeded";

export function quotaFailureWords(
  t: Translator,
  step: Pick<RunStep, "error">,
  formatTime: (iso: string) => string,
): string | undefined {
  if (faultCodeOf(step) !== QUOTA_FAULT_CODE) return undefined;
  const resets = quotaResetTime(
    (step.error as { detail?: unknown } | null | undefined)?.detail,
  );
  return resets === undefined
    ? t("tasks.run.outcome.quota.description")
    : t("tasks.run.outcome.quota.descriptionResets", {
      time: formatTime(resets),
    });
}

const NO_CHANGES_FAULT_CODE =
  /^[A-Z]+_HARNESS_(?:NO_CHANGES|FAILURE_OUTSIDE_CHANGE)$/;

export function noChangesWords(
  step: Pick<RunStep, "error">,
): string | undefined {
  const error = step.error as
    | { code?: unknown; detail?: unknown }
    | null
    | undefined;
  return typeof error?.code === "string" &&
      NO_CHANGES_FAULT_CODE.test(error.code) &&
      typeof error.detail === "string" && error.detail !== ""
    ? error.detail
    : undefined;
}

const DOCUMENT_REFUSED_CODE = "FREEFORM_DOCUMENT_REFUSED";

export function documentRefusalWords(
  step: Pick<RunStep, "error">,
): string | undefined {
  const error = step.error as
    | { code?: unknown; detail?: unknown }
    | null
    | undefined;
  return error?.code === DOCUMENT_REFUSED_CODE &&
      typeof error.detail === "string" && error.detail.trim() !== ""
    ? error.detail.trim()
    : undefined;
}

const AGENT_REQUEST_REFUSED_CODE =
  /^(?:CLAUDE|CODEX|PI)_HARNESS_INPUT_INVALID$/;

export function agentRequestRefusalWords(
  t: Translator,
  step: Pick<RunStep, "error">,
): string | undefined {
  const error = step.error as
    | { code?: unknown; detail?: unknown }
    | null
    | undefined;
  return typeof error?.code === "string" &&
      AGENT_REQUEST_REFUSED_CODE.test(error.code) &&
      typeof error.detail === "string" && error.detail.trim() !== ""
    ? t("tasks.run.stepReason.agentNotStarted", {
      reason: error.detail.trim(),
    })
    : undefined;
}

export function knownFailureWords(
  t: Translator,
  step: Pick<RunStep, "error">,
  fixesSetup = true,
  formatTime: (iso: string) => string = (iso) => iso,
): string | undefined {
  if (step.error === null || step.error === undefined) return undefined;
  if (hasHarnessFault(step)) return t("tasks.timeline.stepFault");
  if (reachedSeatLimit(step)) return t("tasks.timeline.seatCapped");
  const budgetKey = budgetFaultReason(step);
  if (budgetKey) return t(budgetKey);
  const quota = quotaFailureWords(t, step, formatTime);
  if (quota !== undefined) return quota;
  const reasonKey = bakeryReasonKey(faultCodeOf(step), fixesSetup);
  return publishRefusal(step) ?? noChangesWords(step) ??
    documentRefusalWords(step) ?? agentRequestRefusalWords(t, step) ??
    (reasonKey && t(reasonKey));
}

export type EndedRunLine =
  | Readonly<{ kind: "canceled" }>
  | Readonly<{ kind: "seatCapped" }>
  | Readonly<{ kind: "fileCheck"; line: FileCheckLine }>
  | Readonly<{ kind: "reason"; text: string }>
  | Readonly<{ kind: "unexplained" }>
  | Readonly<{ kind: "none" }>;

export function unexplainedFailureKey(
  viewer: Readonly<{ readsOutput: boolean; startsRuns: boolean }>,
) {
  if (!viewer.readsOutput) return "tasks.run.line.stepFailedAskOwner" as const;
  return viewer.startsRuns
    ? "tasks.run.line.stepFailed" as const
    : "tasks.run.line.stepFailedReadOutput" as const;
}

export function endedRunLine(
  t: Translator,
  run: Readonly<
    {
      status: "failed" | "canceled";
      seatLimitStop: boolean;
      fixesSetup?: boolean;
      formatTime?: (iso: string) => string;
    }
  >,
  steps: readonly Pick<RunStep, "status" | "error" | "stepKey" | "passes">[],
  content: boolean,
): EndedRunLine {
  if (run.status === "canceled") return { kind: "canceled" };
  if (run.seatLimitStop) return { kind: "seatCapped" };
  const line = runFileCheckLine(steps);
  if (line) return { kind: "fileCheck", line };
  const failedStep = steps.find((step) => step.status === "failed");
  if (failedStep === undefined || rowExplains(stuckTurnOf(t, failedStep))) {
    return { kind: "none" };
  }
  const words = knownFailureWords(
    t,
    failedStep,
    run.fixesSetup,
    run.formatTime,
  );
  if (words === undefined) return { kind: "unexplained" };
  const refusedRequest = agentRequestRefusalWords(t, failedStep) === words;
  return content || refusedRequest
    ? { kind: "reason", text: words }
    : { kind: "none" };
}

export function lapsedSignOff<
  Step extends Pick<RunStep, "status" | "error">,
>(runStatus: string | undefined, steps: readonly Step[]): Step | null {
  if (runStatus !== "failed") return null;
  return steps.find((step) =>
    step.status === "failed" && faultCodeOf(step) === "APPROVAL_EXPIRED"
  ) ?? null;
}

export function lapsedSignOffLine(
  t: Translator,
  lapsed: Pick<RunStep, "stepKey">,
): string {
  const signOff = signOffOf(lapsed.stepKey);
  return signOff === undefined
    ? t("tasks.stepApproval.outcome.lapsed")
    : t(`tasks.stepApproval.outcome.lapsedOn.${signOff}`);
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

export function stuckTurnOf(
  t: Translator,
  step: Pick<RunStep, "status" | "error" | "stepKey" | "passes">,
): StuckTurn {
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

const rowExplains = (stuck: StuckTurn): boolean =>
  stuck.failure !== undefined ||
  stuck.badge !== undefined && stuck.note !== undefined;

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

export function mergeConflictWords(
  t: Translator,
  step: Pick<RunStep, "status" | "output">,
): string | undefined {
  const { targetSha, conflictingFiles, omittedConflictingFiles } =
    (step.output ?? {}) as Record<string, unknown>;
  if (
    step.status !== "completed" || typeof targetSha !== "string" ||
    !Array.isArray(conflictingFiles) || conflictingFiles.length === 0
  ) return undefined;
  const files = conflictingFiles.join(", ");
  return typeof omittedConflictingFiles === "number" &&
      omittedConflictingFiles > 0
    ? t("tasks.run.step.mergeConflictsMore", {
      files,
      count: omittedConflictingFiles,
    })
    : t("tasks.run.step.mergeConflicts", { files });
}

export function stepTimelineEvents(
  steps: readonly RunStep[],
  t: Translator,
  /** Steps waiting on a model, by id, with what their row says (#70). */
  waiting: ReadonlyMap<string, string> = new Map(),
  /** How a time reads for the person; without it the record's own text shows. */
  formatTime: (iso: string) => string = (iso) => iso,
  stoppedStepId?: string,
  lapsedStepId?: string,
  viewer: Readonly<{
    fixesSetup?: boolean;
    saidAbove?: string;
    stopSaysNothing?: boolean;
    runPaused?: boolean;
  }> = {},
): TimelineRow[] {
  const rowWords = (step: RunStep) => {
    const words = knownFailureWords(t, step, viewer.fixesSetup, formatTime);
    return words === viewer.saidAbove ? undefined : words;
  };
  const labels = stepLabels(t, steps, true);
  return steps.map((step) => {
    const fileLine = fileCheckLine(step);
    const waitingText = waiting.get(step.id);
    const pausedHere = viewer.runPaused === true && step.status === "running";
    const stoppedTheRun = step.id === stoppedStepId;
    const stuck = stuckTurnOf(t, step);
    const badgeSays = stuck.badge !== undefined ||
      step.status === "running" && step.review?.phaseRound !== undefined;
    return {
      id: step.id,
      title: labels.get(step.id)!,
      description: waitingText ??
        (stoppedTheRun
          ? viewer.stopSaysNothing ? "" : t("tasks.run.stopped.step")
          : pausedHere
          ? t("tasks.run.status.paused")
          : badgeSays
          ? ""
          : mergeConflictWords(t, step) ??
            t(`tasks.run.step.${step.status}`)),
      ...(phaseOf(step) === undefined
        ? {}
        : { phaseTitle: phaseOf(step)!.title }),
      ...(gateNoteOf(t, step) === undefined
        ? {}
        : { gateNote: gateNoteOf(t, step)! }),
      ...(stuck.note === undefined ? {} : { turnNote: stuck.note }),
      ...(step.fallbackFromModel === undefined ||
          step.fallbackToModel === undefined
        ? {}
        : {
          switchNote: t("tasks.timeline.modelSwitched", {
            from: step.fallbackFromModel,
            to: step.fallbackToModel,
          }),
        }),
      reason: step.status !== "failed" || step.id === lapsedStepId ||
          stuck.note !== undefined && stuck.badge !== undefined
        ? undefined
        : rowExplains(stuck)
        ? stuck.failure
        : fileLine
        ? undefined
        : rowWords(step),
      time: step.finishedAt ?? step.startedAt ?? step.createdAt,
      timeLabel: formatTime(
        step.finishedAt ?? step.startedAt ?? step.createdAt,
      ),
      status: waitingText !== undefined
        ? "waiting"
        : stoppedTheRun || stuck.badge !== undefined &&
            stuck.failure === undefined
        ? "blocked"
        : pausedHere
        ? "queued"
        : STEP_STATUS[step.status],
    };
  });
}
