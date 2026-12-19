export const START_WORKFLOW_ACTION = "workflow.start";

export type StartWorkflowValue = string | number | boolean;

export type StartWorkflowFields = Readonly<{
  workflow: string;
  inputs: Readonly<Record<string, StartWorkflowValue>>;
}>;

export type StartWorkflowInputs = Readonly<{
  name: string;
  type: string;
  required: boolean;
}>;

export const NEW_START_WORKFLOW: StartWorkflowFields = {
  workflow: "",
  inputs: {},
};

const INPUT_KEYS: ReadonlySet<string> = new Set(["workflow", "with"]);
const WORKFLOW_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function valueOf(value: unknown): StartWorkflowValue | null {
  if (typeof value === "string") return value.startsWith("$") ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  return isPlainObject(value) && Object.keys(value).join() === "$literal" &&
      typeof value.$literal === "string"
    ? value.$literal
    : null;
}

export function startWorkflowOfNode(
  node: Readonly<Record<string, unknown>> | undefined,
): StartWorkflowFields | null {
  const input = node?.with;
  if (input === undefined) return NEW_START_WORKFLOW;
  if (
    !isPlainObject(input) ||
    Object.keys(input).some((key) => !INPUT_KEYS.has(key))
  ) {
    return null;
  }
  const workflow = input.workflow ?? "";
  if (typeof workflow !== "string") return null;
  if (workflow !== "" && !WORKFLOW_ID.test(workflow)) return null;
  const held = input.with ?? {};
  if (!isPlainObject(held)) return null;
  const inputs: Record<string, StartWorkflowValue> = {};
  for (const [name, raw] of Object.entries(held)) {
    const value = valueOf(raw);
    if (value === null) return null;
    inputs[name] = value;
  }
  return { workflow, inputs };
}

export function startWorkflowInput(
  fields: StartWorkflowFields,
): Record<string, unknown> {
  const names = Object.keys(fields.inputs);
  return {
    ...(fields.workflow === "" ? {} : { workflow: fields.workflow }),
    ...(names.length === 0 ? {} : {
      with: Object.fromEntries(names.map((name) => {
        const value = fields.inputs[name];
        return [
          name,
          typeof value === "string" && value.startsWith("$")
            ? { $literal: value }
            : value,
        ];
      })),
    }),
  };
}

export function sameStartWorkflow(
  left: StartWorkflowFields,
  right: StartWorkflowFields,
): boolean {
  return JSON.stringify(startWorkflowInput(left)) ===
    JSON.stringify(startWorkflowInput(right));
}

export function typedInputValue(
  text: string,
  type: string,
): StartWorkflowValue {
  if (type === "integer" || type === "number") {
    const number = Number(text);
    return text.trim() !== "" && Number.isFinite(number) ? number : text;
  }
  if (type === "boolean" && (text === "true" || text === "false")) {
    return text === "true";
  }
  return text;
}

export function withInputValue(
  fields: StartWorkflowFields,
  name: string,
  value: StartWorkflowValue | undefined,
): StartWorkflowFields {
  const { [name]: _dropped, ...others } = fields.inputs;
  return {
    ...fields,
    inputs: value === undefined ? others : { ...others, [name]: value },
  };
}

export function withWorkflow(
  fields: StartWorkflowFields,
  workflow: string,
): StartWorkflowFields {
  return workflow === fields.workflow ? fields : { workflow, inputs: {} };
}

export type StartWorkflowProblem = Readonly<{
  field: "workflow" | "input";
  kind: "workflow" | "input";
  name: string;
}>;

export const isStartWorkflowField = (
  field: string,
): field is StartWorkflowProblem["field"] =>
  field === "workflow" || field === "input";

export function startWorkflowProblems(
  fields: StartWorkflowFields,
  declared: readonly StartWorkflowInputs[] | null,
): readonly StartWorkflowProblem[] {
  if (fields.workflow === "") {
    return [{ field: "workflow", kind: "workflow", name: "" }];
  }
  if (declared === null) return [];
  return declared
    .filter((input) => {
      const value = fields.inputs[input.name];
      const blank = typeof value === "string" && value.trim() === "";
      return input.required && (value === undefined || blank);
    })
    .map((input) => ({
      field: "input" as const,
      kind: "input" as const,
      name: input.name,
    }));
}
