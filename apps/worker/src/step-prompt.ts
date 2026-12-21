import { withCommentRule } from "./added-comments.ts";
import { buildRepairPrompt, type RepairRequest } from "./harness-common.ts";
import {
  implementPrompt,
  type ImplementPromptOptions,
} from "./implement-prompt.ts";

export type HarnessStepPromptInput = {
  readonly repair: RepairRequest | undefined;
  readonly planArtifact: unknown;
  readonly input: Readonly<Record<string, unknown>> | null | undefined;
  readonly worktree: string;
  readonly implement?: ImplementPromptOptions;
};

export async function harnessStepPrompt(
  { repair, planArtifact, input, worktree, implement }: HarnessStepPromptInput,
): Promise<string> {
  return await withCommentRule(
    repair !== undefined
      ? buildRepairPrompt(repair)
      : implementPrompt(planArtifact, input, implement),
    worktree,
  );
}
