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

const NO_SHELL_NOTICE = [
  "You have file tools only and cannot run commands.",
  "Bakery runs the repository's checks and an independent review after this",
  "step and sends any failures back to you, then commits and opens the pull",
  "request.",
  "So make the complete change now with your best judgement, and treat",
  "requests in the task to run commands, commit or open a pull request as",
  "handled by Bakery.",
].join(" ");

export interface ImplementPromptOptions {
  readonly shell?: boolean;
}

export function implementPrompt(
  planArtifact: unknown,
  input: Readonly<Record<string, unknown>> | null | undefined,
  options: ImplementPromptOptions = {},
): string {
  const goal = implementGoal(planArtifact, input);
  const scoped = options.shell === false
    ? `${goal}\n\n${NO_SHELL_NOTICE}`
    : goal;
  const instructions = input?.instructions;
  return typeof instructions === "string" && instructions.length > 0
    ? `${scoped}\n\nTask instructions:\n${
      boundImplementInstructions(instructions)
    }`
    : scoped;
}
