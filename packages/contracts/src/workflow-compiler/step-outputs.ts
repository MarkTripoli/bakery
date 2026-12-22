import type { WorkflowCompilerCatalog } from "./catalog.ts";
import { documentOutputSlot } from "./document-slots.ts";
import type { WorkflowJsonValue } from "./json-value.ts";
import { documentReference, waitOutputType } from "./passes/references.ts";
import type {
  WorkflowActionNode,
  WorkflowNode,
  WorkflowSemanticDocument,
  WorkflowWaitNode,
} from "./schema.ts";
import type { ObjectField, ValueType } from "./types.ts";

export type WorkflowStepOutputNode = WorkflowActionNode | WorkflowWaitNode;

export const STEP_OUTPUT_FIELD_KINDS = Object.freeze(
  [
    "string",
    "number",
    "integer",
    "boolean",
    "null",
    "list",
    "object",
    "json",
  ] as const,
);

export type StepOutputFieldKind = (typeof STEP_OUTPUT_FIELD_KINDS)[number];

export type StepOutputField = Readonly<{
  path: readonly string[];
  type: StepOutputFieldKind;
  itemType: StepOutputFieldKind | null;
  required: boolean;
  nullable: boolean;
  allowedValues: readonly string[] | null;
  sensitive: boolean;
}>;

export type DeclaredStepOutput = Readonly<{
  stepId: string;
  node: WorkflowStepOutputNode;
  type: ValueType | undefined;
}>;

export const MAX_STEP_OUTPUT_FIELDS = 200;
export const MAX_STEP_OUTPUT_FIELD_DEPTH = 8;
const MAX_SAMPLE_DEPTH = 12;
const MAX_SAMPLE_LIST_ITEMS = 3;
const SAMPLE_UUID = "00000000-0000-4000-8000-000000000000";
const SAMPLE_TEXT = "sample";

function requiredField(type: ValueType): ObjectField {
  return { type, required: true, sensitive: false };
}

function withDocumentSlot(
  output: ValueType | undefined,
  slot: string,
  document: ValueType,
): ValueType {
  const slots = new Map<string, ObjectField>();
  slots.set(slot, requiredField(document));
  const fields = new Map<string, ObjectField>(
    output?.kind === "object" ? output.fields : [],
  );
  fields.set("outputs", requiredField({ kind: "object", fields: slots }));
  return { kind: "object", fields };
}

export function stepOutputType(
  node: WorkflowStepOutputNode,
  catalog: WorkflowCompilerCatalog,
): ValueType | undefined {
  if (node.kind === "wait") return waitOutputType(node, catalog);
  const output = catalog.resolveAction(node.action)?.output;
  const slot = documentOutputSlot(node.action, node.outputs);
  if (slot === undefined) return output;
  return withDocumentSlot(
    output,
    slot,
    documentReference(node.outputs?.[0]?.kind),
  );
}

type ChildGroup = Readonly<{
  prefix: readonly string[];
  nodes: readonly WorkflowNode[];
}>;

function childGroups(node: WorkflowNode): readonly ChildGroup[] {
  switch (node.kind) {
    case "action":
    case "wait":
      return [];
    case "sequence":
      return [{ prefix: [], nodes: node.steps }];
    case "branch":
      return [{ prefix: [], nodes: [...node.then, ...node.else] }];
    case "repeat":
      return [{
        prefix: [],
        nodes: [
          ...(node.seed.form === "sequence" ? node.seed.steps : []),
          ...node.steps,
        ],
      }];
    case "forEach":
      return [{ prefix: [], nodes: node.steps }];
    case "route":
      return [{ prefix: [], nodes: node.seats.map((seat) => seat.step) }];
    case "parallel":
      return node.lanes.map((lane) => ({
        prefix: [lane.id],
        nodes: lane.steps,
      }));
  }
}

export function declaredStepOutputs(
  document: WorkflowSemanticDocument,
  catalog: WorkflowCompilerCatalog,
): readonly DeclaredStepOutput[] {
  const declared: DeclaredStepOutput[] = [];
  const visit = (
    nodes: readonly WorkflowNode[],
    prefix: readonly string[],
  ): void => {
    for (const node of nodes) {
      const qualified = [...prefix, node.id];
      if (node.kind === "action" || node.kind === "wait") {
        declared.push(Object.freeze({
          stepId: qualified.join("."),
          node,
          type: stepOutputType(node, catalog),
        }));
      }
      for (const group of childGroups(node)) {
        visit(group.nodes, [...qualified, ...group.prefix]);
      }
    }
  };
  visit(document.steps, []);
  return Object.freeze(declared);
}

export function stepIdOfKey(key: string): string {
  return key.replace(/@\d+/g, "");
}

function withoutNull(type: ValueType): ValueType {
  return type.kind === "nullable" ? withoutNull(type.inner) : type;
}

function fieldKind(type: ValueType): StepOutputFieldKind {
  const base = withoutNull(type);
  switch (base.kind) {
    case "number":
      return base.integer ? "integer" : "number";
    case "nullable":
      return fieldKind(base.inner);
    default:
      return base.kind;
  }
}

function describeField(
  path: readonly string[],
  type: ValueType,
  required: boolean,
  sensitive: boolean,
): StepOutputField {
  const base = withoutNull(type);
  return Object.freeze({
    path: Object.freeze([...path]),
    type: fieldKind(type),
    itemType: base.kind === "list" ? fieldKind(base.item) : null,
    required,
    nullable: type.kind === "nullable" || type.kind === "null",
    allowedValues: base.kind === "string" && base.enum !== undefined
      ? Object.freeze([...base.enum])
      : null,
    sensitive,
  });
}

function holdsSensitive(type: ValueType, depth: number): boolean {
  if (depth > MAX_SAMPLE_DEPTH) return false;
  switch (type.kind) {
    case "nullable":
      return holdsSensitive(type.inner, depth + 1);
    case "list":
      return holdsSensitive(type.item, depth + 1);
    case "object":
      return [...type.fields.values()].some((member) =>
        member.sensitive || holdsSensitive(member.type, depth + 1)
      );
    default:
      return false;
  }
}

export function stepOutputFields(
  type: ValueType | undefined,
): readonly StepOutputField[] {
  const root: ValueType = type ?? { kind: "json" };
  const fields: StepOutputField[] = [
    describeField([], root, true, holdsSensitive(root, 0)),
  ];
  const visit = (current: ValueType, path: readonly string[]): void => {
    const base = withoutNull(current);
    if (base.kind !== "object" || path.length >= MAX_STEP_OUTPUT_FIELD_DEPTH) {
      return;
    }
    for (const [name, field] of base.fields) {
      if (fields.length >= MAX_STEP_OUTPUT_FIELDS) return;
      const fieldPath = [...path, name];
      fields.push(
        describeField(
          fieldPath,
          field.type,
          field.required,
          field.sensitive || holdsSensitive(field.type, 0),
        ),
      );
      if (!field.sensitive) visit(field.type, fieldPath);
    }
  };
  visit(root, []);
  return Object.freeze(fields);
}

function numericConstraint(
  type: Extract<ValueType, { kind: "number" }>,
  key: string,
): number | undefined {
  const value = type.constraints?.[key];
  return typeof value === "number" ? value : undefined;
}

function sampleNumber(type: Extract<ValueType, { kind: "number" }>): number {
  const minimum = numericConstraint(type, "minimum");
  const exclusiveMinimum = numericConstraint(type, "exclusiveMinimum");
  const lowest = minimum ??
    (exclusiveMinimum === undefined ? 0 : exclusiveMinimum + 1);
  const value = type.integer ? Math.ceil(lowest) : lowest;
  const maximum = numericConstraint(type, "maximum");
  return maximum === undefined ? value : Math.min(value, maximum);
}

function sampleListLength(type: Extract<ValueType, { kind: "list" }>): number {
  const minItems = type.constraints?.["minItems"];
  return typeof minItems === "number"
    ? Math.min(Math.max(minItems, 0), MAX_SAMPLE_LIST_ITEMS)
    : 0;
}

function sampleAt(type: ValueType, depth: number): WorkflowJsonValue {
  if (depth > MAX_SAMPLE_DEPTH) return null;
  switch (type.kind) {
    case "string":
      if (type.enum !== undefined && type.enum.length > 0) return type.enum[0]!;
      return type.format === "uuid" ? SAMPLE_UUID : SAMPLE_TEXT;
    case "number":
      return sampleNumber(type);
    case "boolean":
      return true;
    case "null":
    case "json":
      return null;
    case "nullable":
      return sampleAt(type.inner, depth + 1);
    case "list":
      return Array.from(
        { length: sampleListLength(type) },
        () => sampleAt(type.item, depth + 1),
      );
    case "object": {
      const value: Record<string, WorkflowJsonValue> = {};
      for (const [name, field] of type.fields) {
        value[name] = sampleAt(field.type, depth + 1);
      }
      return value;
    }
  }
}

export function sampleStepOutput(
  type: ValueType | undefined,
): WorkflowJsonValue {
  return type === undefined ? null : sampleAt(type, 0);
}
