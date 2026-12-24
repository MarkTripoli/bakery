export const BUILDER_API_VERSION = "bakery.dev/v1";
export const WAIT_STEP = "wait";
export const HAND_TRIGGER = "hand";
export const DEFAULT_WAIT = "1m";

export type BuilderTrigger = typeof HAND_TRIGGER;

export type BuilderText = Readonly<{ kind: "text"; text: string }>;
export type BuilderReference = Readonly<{
  kind: "reference";
  stepId: string;
  path: readonly string[];
}>;
export type BuilderValue = BuilderText | BuilderReference;

export type BuilderStep = Readonly<{
  id: string;
  uses: string;
  values: Readonly<Record<string, BuilderValue>>;
}>;

export type BuilderField = Readonly<{
  name: string;
  multiline: boolean;
  referable: boolean;
}>;

export type BuilderGroup = "actions" | "logic";

export type BuilderAction = Readonly<{
  uses: string;
  group: BuilderGroup;
  idStem: string;
  fields: readonly BuilderField[];
}>;

const PROMPT: BuilderField = {
  name: "prompt",
  multiline: true,
  referable: true,
};

export const BUILDER_ACTIONS: readonly BuilderAction[] = [
  {
    uses: "agent.freeform",
    group: "actions",
    idStem: "agent",
    fields: [PROMPT],
  },
  {
    uses: "rpi.plan",
    group: "actions",
    idStem: "plan",
    fields: [{ name: "designArtifact", multiline: false, referable: true }],
  },
  {
    uses: "human.approval",
    group: "actions",
    idStem: "approve",
    fields: [PROMPT],
  },
  {
    uses: WAIT_STEP,
    group: "logic",
    idStem: "wait",
    fields: [{ name: "duration", multiline: false, referable: false }],
  },
];

export function builderActionOf(uses: string): BuilderAction | undefined {
  return BUILDER_ACTIONS.find((action) => action.uses === uses);
}

const STEP_ID = /^[a-z][a-z0-9_]{1,63}$/;
const REFERENCE =
  /^\$step\.([a-z][a-z0-9_]{1,63})((?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

export function text(value: string): BuilderText {
  return { kind: "text", text: value };
}

export function reference(
  stepId: string,
  path: readonly string[],
): BuilderReference {
  return { kind: "reference", stepId, path: [...path] };
}

export function encodeValue(value: BuilderValue): string {
  if (value.kind === "text") return value.text;
  return ["$step", value.stepId, ...value.path].join(".");
}

export function decodeValue(raw: string): BuilderValue {
  const found = REFERENCE.exec(raw);
  if (found === null) return text(raw);
  const [, stepId = "", rest = ""] = found;
  return reference(stepId, rest === "" ? [] : rest.slice(1).split("."));
}

export function isFilled(value: BuilderValue | undefined): boolean {
  return value !== undefined &&
    (value.kind === "reference" || value.text.trim() !== "");
}

export function freeStepId(stem: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(stem)) return stem;
  let number = 2;
  while (used.has(`${stem}_${number}`)) number += 1;
  return `${stem}_${number}`;
}

export function newBuilderStep(
  uses: string,
  steps: readonly BuilderStep[],
): BuilderStep {
  const action = builderActionOf(uses);
  const id = freeStepId(
    action?.idStem ?? "step",
    steps.map((step) => step.id),
  );
  const values = Object.fromEntries(
    (action?.fields ?? []).map((field) => [
      field.name,
      text(uses === WAIT_STEP ? DEFAULT_WAIT : ""),
    ]),
  );
  return { id, uses, values };
}

export function nodeOf(step: BuilderStep): Record<string, unknown> {
  if (step.uses === WAIT_STEP) {
    const duration = step.values.duration;
    return {
      id: step.id,
      wait: { duration: duration === undefined ? "" : encodeValue(duration) },
    };
  }
  const given = Object.entries(step.values).filter(([, value]) =>
    isFilled(value)
  );
  return {
    id: step.id,
    uses: step.uses,
    ...(given.length === 0 ? {} : {
      with: Object.fromEntries(
        given.map(([name, value]) => [name, encodeValue(value)]),
      ),
    }),
  };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

function slugOf(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  ).slice(0, 63);
  return slug === "" ? "workflow" : slug;
}

export type BuilderBase = Readonly<Record<string, unknown>>;

export function builderBase(
  spec: unknown,
  workflow: Readonly<{ name: string; description: string | null }>,
): BuilderBase {
  const held = record(spec);
  if (held.apiVersion === BUILDER_API_VERSION) {
    return Object.fromEntries(
      Object.entries(held).filter(([name]) => name !== "steps"),
    );
  }
  const description = workflow.description?.trim() ?? "";
  return {
    apiVersion: BUILDER_API_VERSION,
    kind: "workflow",
    name: slugOf(workflow.name),
    description: description === "" ? workflow.name : description,
    inputs: record(held.inputs),
  };
}

export function builderDefinition(
  base: BuilderBase,
  steps: readonly BuilderStep[],
): Record<string, unknown> {
  return { ...base, steps: steps.map(nodeOf) };
}

const ACTION_KEYS = new Set(["id", "uses", "with", "kind"]);
const WAIT_KEYS = new Set(["id", "wait"]);

function waitStepOf(
  node: Record<string, unknown>,
  id: string,
): BuilderStep | null {
  const wait = record(node.wait);
  const keys = Object.keys(wait);
  if (keys.length !== 1 || typeof wait.duration !== "string") return null;
  if (!Object.keys(node).every((key) => WAIT_KEYS.has(key))) return null;
  return { id, uses: WAIT_STEP, values: { duration: text(wait.duration) } };
}

function actionStepOf(
  node: Record<string, unknown>,
  id: string,
): BuilderStep | null {
  if (typeof node.uses !== "string" || node.uses === WAIT_STEP) return null;
  if (node.kind !== undefined && node.kind !== "action") return null;
  if (!Object.keys(node).every((key) => ACTION_KEYS.has(key))) return null;
  const action = builderActionOf(node.uses);
  const given = node.with === undefined ? {} : node.with;
  if (typeof given !== "object" || given === null || Array.isArray(given)) {
    return null;
  }
  const names = new Set((action?.fields ?? []).map((field) => field.name));
  const written = Object.entries(given).flatMap(([name, value]) =>
    names.has(name) && typeof value === "string" ? [[name, value] as const] : []
  );
  if (written.length !== Object.keys(given).length) return null;
  const values: Record<string, BuilderValue> = Object.fromEntries(
    (action?.fields ?? []).map((field) => [field.name, text("")]),
  );
  for (const [name, value] of written) values[name] = decodeValue(value);
  return { id, uses: node.uses, values };
}

export function builderStepOf(raw: unknown): BuilderStep | null {
  const node = record(raw);
  const id = node.id;
  if (typeof id !== "string" || !STEP_ID.test(id)) return null;
  return node.wait === undefined
    ? actionStepOf(node, id)
    : waitStepOf(node, id);
}

export function builderStepsOf(spec: unknown): readonly BuilderStep[] | null {
  const steps = record(spec).steps;
  if (steps === undefined) return [];
  if (!Array.isArray(steps)) return null;
  const read = steps.map(builderStepOf);
  return read.every((step): step is BuilderStep => step !== null) ? read : null;
}

export function moveStep(
  steps: readonly BuilderStep[],
  id: string,
  by: -1 | 1,
): readonly BuilderStep[] {
  const from = steps.findIndex((step) => step.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= steps.length) return steps;
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

export function withValue(
  steps: readonly BuilderStep[],
  id: string,
  name: string,
  value: BuilderValue,
): readonly BuilderStep[] {
  return steps.map((step) =>
    step.id === id
      ? { ...step, values: { ...step.values, [name]: value } }
      : step
  );
}

export function withoutStep(
  steps: readonly BuilderStep[],
  id: string,
): readonly BuilderStep[] {
  return steps.filter((step) => step.id !== id).map((step) => ({
    ...step,
    values: Object.fromEntries(
      Object.entries(step.values).map(([name, value]) => [
        name,
        value.kind === "reference" && value.stepId === id ? text("") : value,
      ]),
    ),
  }));
}

export type DeclaredField = Readonly<{
  path: readonly string[];
  type: string;
  sensitive: boolean;
  allowedValues: readonly string[] | null;
}>;

export type DeclaredOutput = Readonly<{
  stepId: string;
  fields: readonly DeclaredField[];
}>;

export type PickableField = Readonly<{
  stepId: string;
  path: readonly string[];
  type: string;
  allowedValues: readonly string[] | null;
}>;

export type PickableStep = Readonly<{
  stepId: string;
  fields: readonly PickableField[];
}>;

function pickable(fields: readonly DeclaredField[]): readonly DeclaredField[] {
  const open = fields.filter((field) => !field.sensitive);
  const nested = open.filter((field) => field.path.length > 0);
  if (nested.length > 0) {
    return nested.filter((field) => field.type !== "null");
  }
  return open.filter((field) => field.path.length === 0);
}

export function pickableStepsBefore(
  declared: readonly DeclaredOutput[],
  steps: readonly BuilderStep[],
  stepId: string,
): readonly PickableStep[] {
  const index = steps.findIndex((step) => step.id === stepId);
  const earlier = steps.slice(0, Math.max(index, 0)).map((step) => step.id);
  return earlier.flatMap((id) => {
    const found = declared.find((entry) => entry.stepId === id);
    if (found === undefined) return [];
    const fields = pickable(found.fields).map((field) => ({
      stepId: id,
      path: [...field.path],
      type: field.type,
      allowedValues: field.allowedValues === null
        ? null
        : [...field.allowedValues],
    }));
    return fields.length === 0 ? [] : [{ stepId: id, fields }];
  });
}

export const RunStepState = Object.freeze(
  {
    Passed: "passed",
    Failed: "failed",
    NotReached: "notReached",
  } as const,
);
export type RunStepState = (typeof RunStepState)[keyof typeof RunStepState];

export type StepFailure =
  | Readonly<{ kind: "problem"; code: string }>
  | Readonly<{ kind: "outcome"; outcome: string }>;

export type StepResult =
  | Readonly<{ state: "passed"; output: unknown }>
  | Readonly<{ state: "failed"; output: unknown; failure: StepFailure }>
  | Readonly<{ state: "notReached" }>;

export type TestRunIssue = Readonly<{ path: string; code: string }>;

export type TestRunTrace = Readonly<{
  outcome: string;
  validation: Readonly<{ errors: readonly TestRunIssue[] }>;
  steps: readonly Readonly<{ stepId: string; output: unknown }>[];
  stoppedAt: string | null;
}>;

const STEP_PATH = /^\/steps\/(\d+)(?:\/|$)/;
export const FINISHED_OUTCOME = "finished";

function topStepId(key: string): string {
  return key.split(/[.@]/)[0] ?? key;
}

function problemsByStep(
  issues: readonly TestRunIssue[],
  steps: readonly BuilderStep[],
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const issue of issues) {
    const at = STEP_PATH.exec(issue.path);
    const step = at === null ? undefined : steps[Number(at[1])];
    if (step !== undefined && !found.has(step.id)) {
      found.set(step.id, issue.code);
    }
  }
  return found;
}

export function stepResultsOf(
  run: TestRunTrace,
  steps: readonly BuilderStep[],
): ReadonlyMap<string, StepResult> {
  const problems = problemsByStep(run.validation.errors, steps);
  const walked = new Map<string, unknown>();
  for (const step of run.steps) {
    walked.set(topStepId(step.stepId), step.output);
  }
  const stopped = run.stoppedAt === null || run.outcome === FINISHED_OUTCOME
    ? null
    : topStepId(run.stoppedAt);
  const results = new Map<string, StepResult>();
  for (const step of steps) {
    const code = problems.get(step.id);
    if (code !== undefined) {
      results.set(step.id, {
        state: "failed",
        output: undefined,
        failure: { kind: "problem", code },
      });
    } else if (stopped === step.id) {
      results.set(step.id, {
        state: "failed",
        output: walked.get(step.id),
        failure: { kind: "outcome", outcome: run.outcome },
      });
    } else if (walked.has(step.id)) {
      results.set(step.id, { state: "passed", output: walked.get(step.id) });
    } else {
      results.set(step.id, { state: "notReached" });
    }
  }
  return results;
}

export function workflowProblemsOf(
  run: TestRunTrace,
  steps: readonly BuilderStep[],
): readonly string[] {
  return run.validation.errors.filter((issue) => {
    const at = STEP_PATH.exec(issue.path);
    return at === null || steps[Number(at[1])] === undefined;
  }).map((issue) => issue.code);
}

export type RunTally = Readonly<{
  passed: number;
  failed: number;
  notReached: number;
}>;

export function tallyOf(results: ReadonlyMap<string, StepResult>): RunTally {
  const states = [...results.values()].map((result) => result.state);
  return {
    passed: states.filter((state) => state === "passed").length,
    failed: states.filter((state) => state === "failed").length,
    notReached: states.filter((state) => state === "notReached").length,
  };
}

export function outputPreview(output: unknown, limit = 600): string {
  const shown = JSON.stringify(output, null, 2) ?? "null";
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
}
