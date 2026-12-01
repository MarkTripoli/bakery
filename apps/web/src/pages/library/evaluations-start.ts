import type {
  ApiFailure,
  EvaluationBatchCreate,
  EvaluationDefinition,
  SafeProblem,
} from "../../api/client.ts";

import { candidatePin } from "./evaluations-state.ts";

export const RUN_LIMIT = 2000;
export const MAX_REPEATS = 5;
export const MAX_STOP_AT_USD = 200;

export type StartGate = "all" | "rate";

export type StartForm = {
  readonly subject: string;
  readonly version: string;
  readonly datasetId: string;
  readonly scorerIds: readonly string[];
  readonly gate: StartGate;
  readonly rate: string;
  readonly repeats: string;
  readonly stopAt: string;
};

export const EMPTY_START_FORM: StartForm = {
  subject: "",
  version: "",
  datasetId: "",
  scorerIds: [],
  gate: "all",
  rate: "80",
  repeats: "1",
  stopAt: "",
};

export type StartField =
  | "subject"
  | "version"
  | "dataset"
  | "scorers"
  | "rate"
  | "repeats"
  | "stopAt";

export type StartProblem =
  | "chooseSubject"
  | "chooseVersion"
  | "chooseDataset"
  | "chooseScorer"
  | "noChecks"
  | "rateRange"
  | "repeatsRange"
  | "stopAtRange"
  | "tooLarge"
  | "scorerOff"
  | "scorerGone"
  | "datasetGone"
  | "versionRefused";

export type StartProblems = Partial<Record<StartField, StartProblem>>;

export type Subject = {
  readonly kind: "workflow" | "agent";
  readonly id: string;
};

export function subjectValue(subject: Subject): string {
  return subject.kind + ":" + subject.id;
}

export function subjectOf(value: string): Subject | null {
  const [kind, id] = value.split(":");
  return (kind === "workflow" || kind === "agent") && id !== undefined &&
      id !== ""
    ? { kind, id }
    : null;
}

export function isCheck(
  definition: Pick<EvaluationDefinition, "evaluatorType">,
) {
  return definition.evaluatorType === "deterministic";
}

export function isUsable(
  definition: Pick<EvaluationDefinition, "evaluatorType" | "enabled">,
) {
  return definition.enabled && isCheck(definition);
}

function wholeNumber(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

export function repeatsOf(form: StartForm): number | null {
  const repeats = wholeNumber(form.repeats);
  return repeats !== null && repeats >= 1 && repeats <= MAX_REPEATS
    ? repeats
    : null;
}

export function measurementCount(
  counts: {
    readonly cases: number;
    readonly scorers: number;
    readonly repeats: number;
  },
): number {
  return counts.cases * counts.scorers * counts.repeats;
}

export type SummaryFactor = {
  readonly id: "cases" | "scorers" | "repeats";
  readonly count: number;
};

export function summaryFactors(
  counts: {
    readonly cases: number;
    readonly scorers: number;
    readonly repeats: number;
  },
): SummaryFactor[] {
  const factors: SummaryFactor[] = [
    { id: "cases", count: counts.cases },
    { id: "scorers", count: counts.scorers },
    { id: "repeats", count: counts.repeats },
  ];
  return factors.filter((factor) => factor.id === "cases" || factor.count > 1);
}

export function startProblems(
  form: StartForm,
  checks: readonly Pick<EvaluationDefinition, "id">[],
): StartProblems {
  const problems: { -readonly [K in StartField]?: StartProblem } = {};
  if (subjectOf(form.subject) === null) problems.subject = "chooseSubject";
  else if (form.version === "") problems.version = "chooseVersion";
  if (form.datasetId === "") problems.dataset = "chooseDataset";
  if (checks.length === 0) problems.scorers = "noChecks";
  else if (form.scorerIds.length === 0) problems.scorers = "chooseScorer";
  if (form.gate === "rate") {
    const rate = wholeNumber(form.rate);
    if (rate === null || rate < 1 || rate > 100) problems.rate = "rateRange";
  }
  if (repeatsOf(form) === null) problems.repeats = "repeatsRange";
  if (form.stopAt.trim() !== "") {
    const amount = Number(form.stopAt.trim());
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_STOP_AT_USD) {
      problems.stopAt = "stopAtRange";
    }
  }
  return problems;
}

type RepeatableRun = {
  readonly candidate: unknown;
  readonly datasetId: string;
  readonly scorers: readonly {
    readonly scorerId: string;
    readonly required: boolean;
  }[];
  readonly requiredCount: number;
  readonly gate: { readonly rule: string };
  readonly budget: { readonly limitUsd: string | null };
};

function gateOf(rule: string): Pick<StartForm, "gate" | "rate"> {
  const share = /at least (\d+)% passed/.exec(rule);
  return share !== null && !rule.includes("every one passed")
    ? { gate: "rate", rate: share[1] as string }
    : { gate: "all", rate: EMPTY_START_FORM.rate };
}

function repeatsFor(run: RepeatableRun, caseCount: number): string {
  const perRepeat = caseCount * run.scorers.filter((s) => s.required).length;
  if (perRepeat === 0 || run.requiredCount % perRepeat !== 0) {
    return EMPTY_START_FORM.repeats;
  }
  const repeats = run.requiredCount / perRepeat;
  return repeats >= 1 && repeats <= MAX_REPEATS
    ? String(repeats)
    : EMPTY_START_FORM.repeats;
}

export function startFormFrom(
  run: RepeatableRun,
  datasets: readonly {
    readonly id: string;
    readonly cases: readonly unknown[];
  }[],
  usable: readonly { readonly id: string }[],
): StartForm {
  const pin = candidatePin(run.candidate);
  const dataset = datasets.find((entry) => entry.id === run.datasetId);
  const usableIds = new Set(usable.map((entry) => entry.id));
  const limit = run.budget.limitUsd;
  return {
    subject: pin.kind === "other" || pin.id === null
      ? ""
      : subjectValue({ kind: pin.kind, id: pin.id }),
    version: pin.version === null ? "" : String(pin.version),
    datasetId: dataset === undefined ? "" : dataset.id,
    scorerIds: run.scorers.map((s) => s.scorerId).filter((id) =>
      usableIds.has(id)
    ),
    ...gateOf(run.gate.rule),
    repeats: dataset === undefined
      ? EMPTY_START_FORM.repeats
      : repeatsFor(run, dataset.cases.length),
    stopAt: limit === null ? "" : String(Number(limit)),
  };
}

export function createInput(form: StartForm): EvaluationBatchCreate {
  const subject = subjectOf(form.subject) as Subject;
  const stopAt = form.stopAt.trim();
  return {
    datasetId: form.datasetId,
    candidate: {
      kind: subject.kind === "agent" ? "agentVersion" : "workflowVersion",
      id: subject.id,
      version: Number(form.version),
    },
    scorerIds: [...form.scorerIds],
    ...(form.gate === "all"
      ? { requireAllPassed: true }
      : { requireAllPassed: false, minPassRate: Number(form.rate) / 100 }),
    repetitions: repeatsOf(form) as number,
    ...(stopAt === "" ? {} : { budgetLimitUsd: stopAt }),
  };
}

export type StartRefusal =
  | {
    readonly field: StartField;
    readonly problem: StartProblem;
    readonly reload: boolean;
  }
  | { readonly field: null };

function problemOf(error: unknown): SafeProblem | null {
  if (typeof error !== "object" || error === null) return null;
  const failure = error as Partial<ApiFailure>;
  return failure.kind === "problem" ? failure.problem ?? null : null;
}

function issueCode(problem: SafeProblem, path: string): string | null {
  const issue = problem.issues?.find((entry) => entry.path === path);
  return issue === undefined ? null : issue.message.replaceAll(" ", "_");
}

export type StartChoice = {
  readonly datasetId: string;
  readonly scorerIds: readonly string[];
  readonly knownDatasetIds: readonly string[];
  readonly knownScorerIds: readonly string[];
};

function lostChoice(choice: StartChoice): StartRefusal {
  if (!choice.knownDatasetIds.includes(choice.datasetId)) {
    return { field: "dataset", problem: "datasetGone", reload: true };
  }
  if (choice.scorerIds.some((id) => !choice.knownScorerIds.includes(id))) {
    return { field: "scorers", problem: "scorerGone", reload: true };
  }
  return { field: null };
}

export function startRefusal(
  error: unknown,
  choice: StartChoice,
): StartRefusal {
  const problem = problemOf(error);
  if (problem === null) return { field: null };
  if (problem.status === 404) return lostChoice(choice);
  if (issueCode(problem, "/candidate") !== null) {
    return { field: "version", problem: "versionRefused", reload: false };
  }
  if (issueCode(problem, "/scorerIds") === "scorer_disabled") {
    return { field: "scorers", problem: "scorerOff", reload: true };
  }
  if (issueCode(problem, "/datasetId") === "batch_too_large") {
    return { field: "dataset", problem: "tooLarge", reload: false };
  }
  return { field: null };
}

export function pendingMeasurements(
  batch: {
    readonly state: string;
    readonly requiredCount: number;
    readonly measuredCount: number;
  },
): number {
  return batch.state === "running" || batch.state === "queued"
    ? Math.max(0, batch.requiredCount - batch.measuredCount)
    : 0;
}

export function nextBatchSize(pending: number): number {
  return Math.min(pending, RUN_LIMIT);
}
