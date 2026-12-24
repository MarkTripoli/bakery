import type { MessageKey } from "@bakery/i18n";
import { BUILDER_COPY } from "./builder-copy.ts";
import type { BuilderReference, BuilderStep } from "./builder-draft.ts";
import { ACTION_TITLES } from "./workflow-state.ts";

export type Say = (
  key: MessageKey,
  values?: Readonly<Record<string, string | number>>,
) => string;

export function stepTitle(uses: string, say: Say): string {
  const key = BUILDER_COPY[uses]?.title ?? ACTION_TITLES[uses];
  return key === undefined ? uses : say(key);
}

export function stepNumberLabel(
  steps: readonly BuilderStep[],
  stepId: string,
  say: Say,
): string {
  const index = steps.findIndex((step) => step.id === stepId);
  return index < 0
    ? stepId
    : say("library.builder.stepNumber", { number: index + 1 });
}

export function referenceLabel(
  value: BuilderReference,
  steps: readonly BuilderStep[],
  say: Say,
): string {
  const step = stepNumberLabel(steps, value.stepId, say);
  return value.path.length === 0
    ? say("library.builder.referenceWhole", { step })
    : say("library.builder.reference", {
      step,
      field: value.path.join(" › "),
    });
}
