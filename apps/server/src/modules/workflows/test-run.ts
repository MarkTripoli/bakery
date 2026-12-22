import type { JsonValue } from "@bakery/contracts/contracts";
import { isEngineProjectionAction } from "@bakery/contracts/workflow-action-registry";
import {
  type DeclaredStepOutput,
  declaredStepOutputs,
  inputTypesOf,
  literalMatches,
  sampleStepOutput,
  stepIdOfKey,
  type StepOutputField,
  stepOutputFields,
  type ValueType,
  type WorkflowCompilerCatalog,
  type WorkflowJsonValue,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import {
  type ActionDispatch,
  CURRENT_INTERPRETER_REVISION,
  INTERPRETER_REVISIONS,
  type NextStep,
  type RunState,
  type StepRecord,
  type WaitDispatch,
  WorkflowInterpreterError,
} from "@bakery/contracts/workflow-interpreter";

export const WorkflowTestRunOutcome = Object.freeze(
  {
    Invalid: "invalid",
    Unsupported: "unsupported",
    Finished: "finished",
    Failed: "failed",
    Canceled: "canceled",
    TimedOut: "timed_out",
    NeedsHuman: "needs_human",
    Paused: "paused",
    StepLimitReached: "step_limit_reached",
    EngineError: "engine_error",
  } as const,
);
export type WorkflowTestRunOutcome =
  (typeof WorkflowTestRunOutcome)[keyof typeof WorkflowTestRunOutcome];

export const WorkflowTestRunOutputSource = Object.freeze(
  { Sample: "sample", Generated: "generated", Projected: "projected" } as const,
);
export type WorkflowTestRunOutputSource = (typeof WorkflowTestRunOutputSource)[
  keyof typeof WorkflowTestRunOutputSource
];

export const MAX_TEST_RUN_STEPS = 1000;
export const MAX_DECLARED_STEP_OUTPUTS = 1000;
const MAX_TEST_RUN_ISSUES = 100;

export type WorkflowTestRunIssue = {
  path: string;
  code: string;
  message: string;
};

export type WorkflowTestRunStepKind = "action" | "wait";

export type WorkflowStepOutputFieldReport = {
  path: string[];
  type: StepOutputField["type"];
  itemType: StepOutputField["itemType"];
  required: boolean;
  nullable: boolean;
  allowedValues: string[] | null;
  sensitive: boolean;
};

export type WorkflowStepOutputDeclaration = {
  stepId: string;
  kind: WorkflowTestRunStepKind;
  uses: string | null;
  fields: WorkflowStepOutputFieldReport[];
};

export type WorkflowTestRunStep = {
  key: string;
  stepId: string;
  kind: WorkflowTestRunStepKind;
  uses: string | null;
  input: JsonValue | null;
  output: JsonValue;
  outputSource: WorkflowTestRunOutputSource;
};

export type WorkflowTestRunTrace = {
  outcome: WorkflowTestRunOutcome;
  declaredOutputs: WorkflowStepOutputDeclaration[];
  steps: WorkflowTestRunStep[];
  stoppedAt: string | null;
  engineError: WorkflowTestRunIssue | null;
  sampleErrors: WorkflowTestRunIssue[];
};

export type WorkflowTestRunSampleOutput = Readonly<{
  stepKey: string;
  output: JsonValue;
}>;

export type WorkflowTestRunSamples = Readonly<{
  inputs?: JsonValue | undefined;
  stepOutputs?: readonly WorkflowTestRunSampleOutput[] | undefined;
}>;

const SAMPLE_ISSUE_MESSAGES = Object.freeze(
  {
    test_run_inputs_not_object:
      "Sample inputs must be an object keyed by the workflow's input names.",
    test_run_input_unknown:
      "This sample input is not declared by the workflow. Remove it or declare the input.",
    test_run_input_mismatch:
      "This sample input does not match the type the workflow declares for it.",
    test_run_step_unknown:
      "No step of this workflow has this key. Use a step id or key the test run reports.",
    test_run_step_output_duplicate:
      "This step already has a sample output. Keep one sample per step key.",
    test_run_step_output_mismatch:
      "This sample output does not match the step's declared output shape.",
  } as const,
);
type SampleIssueCode = keyof typeof SAMPLE_ISSUE_MESSAGES;

function sampleIssue(
  path: string,
  code: SampleIssueCode,
): WorkflowTestRunIssue {
  return { path, code, message: SAMPLE_ISSUE_MESSAGES[code] };
}

function engineIssue(error: WorkflowInterpreterError): WorkflowTestRunIssue {
  return { path: "", code: error.code, message: error.message };
}

function contractJson(value: WorkflowJsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(contractJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, contractJson(item)]),
    );
  }
  return value;
}

function isJsonObject(
  value: JsonValue | undefined,
): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapePointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function fieldReport(field: StepOutputField): WorkflowStepOutputFieldReport {
  return {
    path: [...field.path],
    type: field.type,
    itemType: field.itemType,
    required: field.required,
    nullable: field.nullable,
    allowedValues: field.allowedValues === null
      ? null
      : [...field.allowedValues],
    sensitive: field.sensitive,
  };
}

export function stepOutputDeclarations(
  declared: readonly DeclaredStepOutput[],
): WorkflowStepOutputDeclaration[] {
  return declared.slice(0, MAX_DECLARED_STEP_OUTPUTS).map((
    { stepId, node, type },
  ) => ({
    stepId,
    kind: node.kind,
    uses: node.kind === "action" ? node.action : null,
    fields: stepOutputFields(type).map(fieldReport),
  }));
}

type SampleInputs = Readonly<{
  values: Record<string, JsonValue>;
  issues: readonly WorkflowTestRunIssue[];
}>;

export function resolveSampleInputs(
  document: WorkflowSemanticDocument,
  catalog: WorkflowCompilerCatalog,
  supplied: JsonValue | undefined,
): SampleInputs {
  const { types } = inputTypesOf(document, catalog);
  if (supplied !== undefined && !isJsonObject(supplied)) {
    return {
      values: {},
      issues: [sampleIssue("/inputs", "test_run_inputs_not_object")],
    };
  }
  const given: Record<string, JsonValue> = isJsonObject(supplied)
    ? supplied
    : {};
  const issues: WorkflowTestRunIssue[] = [];
  const values: Record<string, JsonValue> = {};
  for (const [name, value] of Object.entries(given)) {
    const type = types.get(name);
    if (type === undefined) {
      issues.push(sampleIssue("/inputs", "test_run_input_unknown"));
    } else if (!literalMatches(value, type)) {
      issues.push(
        sampleIssue(
          `/inputs/${escapePointerSegment(name)}`,
          "test_run_input_mismatch",
        ),
      );
    } else {
      values[name] = value;
    }
  }
  for (const [name, type] of types) {
    if (!Object.hasOwn(values, name) && !Object.hasOwn(given, name)) {
      values[name] = contractJson(sampleStepOutput(type));
    }
  }
  return { values, issues };
}

type SampleOutputs = Readonly<{
  outputs: ReadonlyMap<string, JsonValue>;
  issues: readonly WorkflowTestRunIssue[];
}>;

export function resolveSampleOutputs(
  declared: readonly DeclaredStepOutput[],
  supplied: readonly WorkflowTestRunSampleOutput[],
): SampleOutputs {
  const byStepId = new Map<string, DeclaredStepOutput>(
    declared.map((entry) => [entry.stepId, entry] as const),
  );
  const outputs = new Map<string, JsonValue>();
  const issues: WorkflowTestRunIssue[] = [];
  supplied.forEach(({ stepKey, output }, index) => {
    const declaration = byStepId.get(stepIdOfKey(stepKey));
    if (declaration === undefined) {
      issues.push(
        sampleIssue(`/stepOutputs/${index}/stepKey`, "test_run_step_unknown"),
      );
    } else if (outputs.has(stepKey)) {
      issues.push(
        sampleIssue(
          `/stepOutputs/${index}/stepKey`,
          "test_run_step_output_duplicate",
        ),
      );
    } else if (
      declaration.type !== undefined &&
      !literalMatches(output, declaration.type)
    ) {
      issues.push(
        sampleIssue(
          `/stepOutputs/${index}/output`,
          "test_run_step_output_mismatch",
        ),
      );
    } else {
      outputs.set(stepKey, output);
    }
  });
  return { outputs, issues };
}

type CompletedStep = Readonly<{
  step: WorkflowTestRunStep;
  record: StepRecord;
}>;

function suppliedOutput(
  outputs: ReadonlyMap<string, JsonValue>,
  key: string,
): JsonValue | undefined {
  if (outputs.has(key)) return outputs.get(key);
  const stepId = stepIdOfKey(key);
  return outputs.has(stepId) ? outputs.get(stepId) : undefined;
}

function hasSuppliedOutput(
  outputs: ReadonlyMap<string, JsonValue>,
  key: string,
): boolean {
  return outputs.has(key) || outputs.has(stepIdOfKey(key));
}

function completeStep(
  dispatch: ActionDispatch | WaitDispatch,
  types: ReadonlyMap<string, ValueType | undefined>,
  outputs: ReadonlyMap<string, JsonValue>,
): CompletedStep {
  const stepId = stepIdOfKey(dispatch.key);
  const action = dispatch.kind === "action" ? dispatch.action : null;
  const input = dispatch.kind === "action"
    ? contractJson(dispatch.input)
    : null;
  let output: JsonValue;
  let outputSource: WorkflowTestRunOutputSource;
  if (hasSuppliedOutput(outputs, dispatch.key)) {
    output = suppliedOutput(outputs, dispatch.key) ?? null;
    outputSource = WorkflowTestRunOutputSource.Sample;
  } else if (
    action !== null && input !== null && isEngineProjectionAction(action)
  ) {
    output = input;
    outputSource = WorkflowTestRunOutputSource.Projected;
  } else {
    output = contractJson(sampleStepOutput(types.get(stepId)));
    outputSource = WorkflowTestRunOutputSource.Generated;
  }
  return {
    step: {
      key: dispatch.key,
      stepId,
      kind: dispatch.kind,
      uses: action,
      input,
      output,
      outputSource,
    },
    record: { status: "completed", output },
  };
}

function dispatchedSteps(
  next: NextStep,
): readonly (ActionDispatch | WaitDispatch)[] {
  if (next.kind === "dispatch") return [next.step];
  if (next.kind === "dispatch_many") return next.steps;
  return [];
}

type Ending = Readonly<{
  outcome: WorkflowTestRunOutcome;
  stoppedAt: string | null;
}>;

function endingOf(next: NextStep): Ending | undefined {
  switch (next.kind) {
    case "finished":
      return { outcome: WorkflowTestRunOutcome.Finished, stoppedAt: null };
    case "halted":
      return { outcome: next.outcome, stoppedAt: next.key };
    case "paused":
      return { outcome: WorkflowTestRunOutcome.Paused, stoppedAt: next.key };
    default:
      return undefined;
  }
}

export type WorkflowTestRunWalk = Readonly<{
  outcome: WorkflowTestRunOutcome;
  steps: WorkflowTestRunStep[];
  stoppedAt: string | null;
  engineError: WorkflowTestRunIssue | null;
}>;

export function walkWorkflowTestRun(
  document: WorkflowSemanticDocument,
  catalog: WorkflowCompilerCatalog,
  inputs: Readonly<Record<string, JsonValue>>,
  outputs: ReadonlyMap<string, JsonValue>,
): WorkflowTestRunWalk {
  const interpret = INTERPRETER_REVISIONS[CURRENT_INTERPRETER_REVISION]!;
  const types = new Map<string, ValueType | undefined>(
    declaredStepOutputs(document, catalog).map((entry) =>
      [entry.stepId, entry.type] as const
    ),
  );
  const deliveryType = catalog.delivery();
  const task = sampleStepOutput(catalog.task());
  const delivery = deliveryType === undefined
    ? undefined
    : sampleStepOutput(deliveryType);
  const records = new Map<string, StepRecord>();
  const steps: WorkflowTestRunStep[] = [];
  const state = (): RunState => ({
    inputs,
    task,
    ...(delivery === undefined ? {} : { delivery }),
    run: {},
    steps: records,
  });
  for (
    let turn = 0;
    turn < MAX_TEST_RUN_STEPS && steps.length < MAX_TEST_RUN_STEPS;
    turn += 1
  ) {
    let next: NextStep;
    try {
      next = interpret(document, state());
    } catch (error) {
      if (!(error instanceof WorkflowInterpreterError)) throw error;
      return {
        outcome: WorkflowTestRunOutcome.EngineError,
        steps,
        stoppedAt: null,
        engineError: engineIssue(error),
      };
    }
    const ending = endingOf(next);
    if (ending !== undefined) {
      return { ...ending, steps, engineError: null };
    }
    for (const dispatch of dispatchedSteps(next)) {
      if (steps.length >= MAX_TEST_RUN_STEPS) break;
      const completed = completeStep(dispatch, types, outputs);
      records.set(dispatch.key, completed.record);
      steps.push(completed.step);
    }
  }
  return {
    outcome: WorkflowTestRunOutcome.StepLimitReached,
    steps,
    stoppedAt: null,
    engineError: null,
  };
}

export function testRunCompiledWorkflow(
  document: WorkflowSemanticDocument,
  catalog: WorkflowCompilerCatalog,
  samples: WorkflowTestRunSamples,
): WorkflowTestRunTrace {
  const declared = declaredStepOutputs(document, catalog);
  const declaredOutputs = stepOutputDeclarations(declared);
  const inputs = resolveSampleInputs(document, catalog, samples.inputs);
  const outputs = resolveSampleOutputs(declared, samples.stepOutputs ?? []);
  const sampleErrors = [...inputs.issues, ...outputs.issues].slice(
    0,
    MAX_TEST_RUN_ISSUES,
  );
  if (sampleErrors.length > 0) {
    return {
      outcome: WorkflowTestRunOutcome.Invalid,
      declaredOutputs,
      steps: [],
      stoppedAt: null,
      engineError: null,
      sampleErrors,
    };
  }
  return {
    ...walkWorkflowTestRun(document, catalog, inputs.values, outputs.outputs),
    declaredOutputs,
    sampleErrors,
  };
}

export function testRunWithoutWalk(
  outcome: WorkflowTestRunOutcome,
): WorkflowTestRunTrace {
  return {
    outcome,
    declaredOutputs: [],
    steps: [],
    stoppedAt: null,
    engineError: null,
    sampleErrors: [],
  };
}
