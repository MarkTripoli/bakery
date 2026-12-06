import {
  carriedInputs,
  type DeclaredInput,
  defaultInputs,
  fixedValueOf,
  type SeatFill,
  type SeatProblem,
  type SeatSource,
} from "./seat-call.ts";
import type { SeatSeed } from "./team-route.ts";

export type FormVersion = {
  readonly id: string;
  readonly workflowId: string;
  readonly revision: number;
  readonly published: boolean;
  readonly inputs: readonly DeclaredInput[];
};

export type FormWorkflow = {
  readonly id: string;
  readonly versions: readonly FormVersion[];
};

export type SeatForm = {
  readonly kind: SeatSeed["kind"];
  readonly agent: string;
  readonly role: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly inputs: Readonly<Record<string, SeatSource>>;
};

export const FORM_WORKFLOW_MISSING = "form_workflow_missing";
export const FORM_VERSION_MISSING = "form_version_missing";
export const FORM_INPUT_MISSING = "call_input_missing";
export const FORM_VERSION_WITHDRAWN = "call_version_unavailable";

export function publishedOf(
  workflow: FormWorkflow | undefined,
): readonly FormVersion[] {
  return (workflow?.versions ?? []).filter((version) => version.published);
}

export function formOf(
  seed: SeatSeed,
  versionOf: (versionId: string) => FormVersion | undefined,
): SeatForm {
  const held = seed.call === null ? undefined : versionOf(seed.call.workflow);
  return {
    kind: seed.kind,
    agent: seed.agentVersionId ?? "",
    role: seed.role,
    workflowId: held?.workflowId ?? "",
    versionId: held?.published ? held.id : "",
    inputs: seed.call?.inputs ?? {},
  };
}

export function withdrawnIn(
  seed: SeatSeed,
  versionOf: (versionId: string) => FormVersion | undefined,
): boolean {
  const held = seed.call === null ? undefined : versionOf(seed.call.workflow);
  return held !== undefined && !held.published;
}

export function pickWorkflow(
  form: SeatForm,
  workflow: FormWorkflow | undefined,
): SeatForm {
  const newest = publishedOf(workflow)[0];
  return {
    ...form,
    workflowId: workflow?.id ?? "",
    versionId: newest?.id ?? "",
    inputs: newest === undefined ? {} : defaultInputs(newest.inputs),
  };
}

export function pickVersion(
  form: SeatForm,
  version: FormVersion | undefined,
): { readonly form: SeatForm; readonly updated: boolean } {
  if (version === undefined) {
    return { form: { ...form, versionId: "", inputs: {} }, updated: false };
  }
  const carried = carriedInputs(form.inputs, version.inputs);
  return {
    form: {
      ...form,
      versionId: version.id,
      inputs: defaultInputs(version.inputs, carried.inputs),
    },
    updated: carried.dropped,
  };
}

export function withInput(
  form: SeatForm,
  name: string,
  source: SeatSource | undefined,
): SeatForm {
  const { [name]: _replaced, ...others } = form.inputs;
  return {
    ...form,
    inputs: source === undefined ? others : { ...others, [name]: source },
  };
}

export function withFixedText(
  form: SeatForm,
  input: DeclaredInput,
  text: string,
): SeatForm {
  return withInput(form, input.name, {
    kind: "fixed",
    value: fixedValueOf(text, input.type),
  });
}

function isSet(source: SeatSource | undefined): boolean {
  return source !== undefined &&
    !(source.kind === "fixed" && source.value === "");
}

export function formProblems(
  form: SeatForm,
  version: FormVersion | undefined,
): readonly SeatProblem[] {
  if (form.kind !== "workflow") return [];
  const problem = (
    field: SeatProblem["field"],
    code: string,
    input?: string,
  ): SeatProblem => ({
    index: -1,
    field,
    code,
    ...(input === undefined ? {} : { input }),
  });
  if (form.workflowId === "") {
    return [problem("workflow", FORM_WORKFLOW_MISSING)];
  }
  if (version === undefined) {
    return [problem("version", FORM_VERSION_MISSING)];
  }
  return version.inputs
    .filter((input) => input.required && !isSet(form.inputs[input.name]))
    .map((input) => problem("input", FORM_INPUT_MISSING, input.name));
}

export function fillOf(
  form: SeatForm,
  version: FormVersion | undefined,
): SeatFill {
  if (form.kind === "person") return { kind: "person", role: form.role.trim() };
  if (form.kind === "agent") {
    return {
      kind: "agent",
      agentVersionId: form.agent === "" ? null : form.agent,
    };
  }
  const declared = new Set((version?.inputs ?? []).map((input) => input.name));
  return {
    kind: "workflow",
    call: {
      workflow: form.versionId,
      inputs: Object.fromEntries(
        Object.entries(form.inputs).filter(([name, source]) =>
          declared.has(name) && isSet(source)
        ),
      ),
    },
  };
}
