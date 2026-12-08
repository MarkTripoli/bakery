import { DocumentPhaseSchema } from "../../../packages/contracts/src/artifact-kinds.ts";
import { boundImplementInstructions } from "../../../packages/contracts/src/implement-instructions.ts";

function phaseScope(value: unknown): string | undefined {
  const phase = DocumentPhaseSchema.safeParse(value);
  if (!phase.success) return undefined;
  const { number, total, title } = phase.data;
  return [
    `Build only phase ${number} of ${total} of that plan: ${
      JSON.stringify(title)
    }.`,
    ...(number === 1
      ? []
      : ["Earlier phases are already committed on this branch."]),
    ...(number === total ? [] : ["Leave later phases for later steps."]),
  ].join(" ");
}

export function implementGoal(
  planArtifact: unknown,
  input: Readonly<Record<string, unknown>> | null | undefined,
): string {
  const base = [
    "Implement the task pinned by plan artifact",
    planArtifact,
    "inside the current repository working tree.",
    "Edit files in place. Do not push, publish, or contact external services",
    "other than the model provider itself.",
  ].join(" ");
  return [base, phaseScope(input?.phase)].filter(Boolean).join("\n\n");
}

export function implementPrompt(
  planArtifact: unknown,
  input: Readonly<Record<string, unknown>> | null | undefined,
): string {
  const scoped = implementGoal(planArtifact, input);
  const instructions = input?.instructions;
  return typeof instructions === "string" && instructions.length > 0
    ? `${scoped}\n\nTask instructions:\n${
      boundImplementInstructions(instructions)
    }`
    : scoped;
}
