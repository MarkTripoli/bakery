import { StandardError } from "@bakery/contracts/http";
import type { z } from "zod";

export type RefusalIssue = Readonly<{
  path: readonly PropertyKey[];
  code: string;
  message: string;
}>;

export function fieldIssue(
  path: readonly PropertyKey[],
  message: string,
  code = "refused",
): RefusalIssue {
  return { path, code, message };
}

export function schemaIssues(
  error: z.ZodError,
  prefix: readonly PropertyKey[],
): RefusalIssue[] {
  return error.issues.map((issue) =>
    fieldIssue([...prefix, ...issue.path], issue.message, issue.code)
  );
}

export function refuseFields(
  issues: readonly RefusalIssue[],
  params: Readonly<Record<string, string>> = {},
): never {
  throw new StandardError({
    code: "VALIDATION_FAILED",
    params: { ...params, issues },
  });
}
