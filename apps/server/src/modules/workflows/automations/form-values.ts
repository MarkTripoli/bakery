import { StandardError } from "@bakery/contracts/http";
import type { FormField } from "./trigger.ts";

export type FormAnswer = string | number | boolean;

type Issue = Readonly<{
  path: readonly string[];
  code: string;
  message: string;
}>;

const MAX_TEXT_LENGTH = 4000;

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null ||
    (typeof value === "string" && value.trim() === "");
}

function issueFor(
  field: FormField,
  value: unknown,
): { answer?: FormAnswer; issue?: Issue } {
  const path = ["values", field.name];
  if (isBlank(value)) {
    return field.required
      ? {
        issue: {
          path,
          code: "required",
          message: `${field.name} is required`,
        },
      }
      : {};
  }
  if (field.type === "text") {
    if (typeof value !== "string") {
      return {
        issue: {
          path,
          code: "must_be_text",
          message: `${field.name} must be text`,
        },
      };
    }
    if (value.length > MAX_TEXT_LENGTH) {
      return {
        issue: {
          path,
          code: "too_long",
          message:
            `${field.name} must be at most ${MAX_TEXT_LENGTH} characters`,
        },
      };
    }
    return { answer: value.trim() };
  }
  if (field.type === "number") {
    return typeof value === "number" && Number.isFinite(value)
      ? { answer: value }
      : {
        issue: {
          path,
          code: "must_be_number",
          message: `${field.name} must be a number`,
        },
      };
  }
  return typeof value === "boolean" ? { answer: value } : {
    issue: {
      path,
      code: "must_be_boolean",
      message: `${field.name} must be true or false`,
    },
  };
}

export function checkFormValues(
  fields: readonly FormField[],
  values: unknown,
): Record<string, FormAnswer> {
  if (!plainObject(values)) {
    throw unprocessableIssues([{
      path: ["values"],
      code: "values_not_object",
      message: "values must be an object keyed by field name",
    }]);
  }
  const answers: Record<string, FormAnswer> = {};
  const issues: Issue[] = [];
  for (const field of fields) {
    const checked = issueFor(field, values[field.name]);
    if (checked.issue) issues.push(checked.issue);
    if (checked.answer !== undefined) answers[field.name] = checked.answer;
  }
  const declared = new Set(fields.map((field) => field.name));
  for (const key of Object.keys(values).sort()) {
    if (!declared.has(key)) {
      issues.push({
        path: ["values", key],
        code: "unknown_field",
        message: `${key} is not a field of this form`,
      });
    }
  }
  if (issues.length > 0) throw unprocessableIssues(issues);
  return answers;
}

function unprocessableIssues(issues: readonly Issue[]): StandardError {
  return new StandardError({
    code: "UNPROCESSABLE",
    params: { issues: issues.map((issue) => ({ ...issue })) },
  });
}
