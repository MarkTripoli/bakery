import type { Translator } from "./format.ts";
import type { MessageKey } from "./keys.ts";

const KNOWN_STEPS = {
  brief: "tasks.timeline.step.brief",
  implement: "tasks.timeline.step.implement",
  pr_description: "tasks.timeline.step.prDescription",
  "plan_size.stop_before_building": "tasks.timeline.step.onePhaseCheck",
  "outline_review_verdict.stop_on_outline_review":
    "tasks.timeline.step.outlineReviewCheck",
  "plan_review_verdict.stop_on_plan_review":
    "tasks.timeline.step.planReviewCheck",
  "build_result.stop_on_a_failed_phase": "tasks.timeline.step.everyPhaseCheck",
} as const satisfies Record<string, MessageKey>;

const PRESET_STEPS = {
  "flow.brief": "tasks.timeline.step.brief",
  "flow.implement": "tasks.timeline.step.implement",
  "flow.check": "tasks.timeline.step.check",
  "flow.review": "tasks.timeline.step.review",
} as const satisfies Record<string, MessageKey>;

const PRESET_REPAIR_STEPS = {
  repair_implement: "tasks.timeline.step.fixFindings",
  repair_check: "tasks.timeline.step.checkAgain",
  repair_review: "tasks.timeline.step.reviewAgain",
} as const satisfies Record<string, MessageKey>;

const PRESET_REPAIR_KEY = /^repair@\d+\.(repair_(?:implement|check|review))$/;

const LOOPED_STEP_KEY = /^.*@(\d+)\.(.+)$/;

const SIGN_OFF_STEPS = {
  "plan_signoff.approve": "plan",
  "plan_signoff.revise.approve_again": "plan",
  "outline_signoff.approve": "outline",
  "outline_signoff.revise.approve_again": "outline",
  "design_signoff.approve": "design",
  "prd_signoff.approve": "requirements",
  "tdd_signoff.approve": "technicalDesign",
} as const;

export type SignOff = (typeof SIGN_OFF_STEPS)[keyof typeof SIGN_OFF_STEPS];

export function stepName(stepKey: string | null): string {
  if (stepKey === null) return "step";
  const words = stepKey.replace(/[._-]+/g, " ").trim().toLowerCase();
  return words === "" ? "step" : words;
}

export function capitalized(text: string): string {
  return text.length === 0 ? text : text[0]!.toUpperCase() + text.slice(1);
}

export function loopedStep(
  stepKey: string,
): { leaf: string; pass: number } | null {
  const match = LOOPED_STEP_KEY.exec(stepKey);
  return match === null ? null : { pass: Number(match[1]), leaf: match[2]! };
}

const LOOP_PASS = /@\d+(?=\.|$)/g;

export function signOffOf(stepKey: string): SignOff | undefined {
  const unlooped = stepKey.replace(LOOP_PASS, "");
  const leaf = loopedStep(stepKey)?.leaf ?? stepKey;
  return SIGN_OFF_STEPS[unlooped as keyof typeof SIGN_OFF_STEPS] ??
    SIGN_OFF_STEPS[leaf as keyof typeof SIGN_OFF_STEPS];
}

export function presetStepMessage(stepKey: string): MessageKey | undefined {
  const repair = PRESET_REPAIR_KEY.exec(stepKey)?.[1];
  return repair === undefined
    ? PRESET_STEPS[stepKey as keyof typeof PRESET_STEPS]
    : PRESET_REPAIR_STEPS[repair as keyof typeof PRESET_REPAIR_STEPS];
}

const REWRITTEN_DOCUMENT_STEPS: Readonly<Record<string, string>> = {
  "plan_signoff.revise.rewrite": "plan",
  "outline_signoff.revise.rewrite": "outline",
};

export function loopedStepTitle(
  t: Translator,
  stepKey: string,
  leaf: string,
): string {
  const preset = presetStepMessage(stepKey);
  if (preset !== undefined) return t(preset);
  const unlooped = stepKey.replace(LOOP_PASS, "");
  const placed = SIGN_OFF_STEPS[unlooped as keyof typeof SIGN_OFF_STEPS] ===
      undefined
    ? REWRITTEN_DOCUMENT_STEPS[unlooped] ?? leaf
    : unlooped;
  return unplacedStepTitle(t, placed);
}

export function unplacedStepTitle(t: Translator, stepKey: string): string {
  const preset = presetStepMessage(stepKey);
  if (preset !== undefined) return t(preset);
  const signOff = signOffOf(stepKey);
  if (signOff !== undefined) return t(`tasks.signOff.title.${signOff}`);
  const known = KNOWN_STEPS[stepKey as keyof typeof KNOWN_STEPS];
  return known ? t(known) : capitalized(stepName(stepKey));
}

export function timelineStepName(t: Translator, stepKey: string): string {
  const looped = loopedStep(stepKey);
  if (looped === null) return unplacedStepTitle(t, stepKey);
  const title = loopedStepTitle(t, stepKey, looped.leaf);
  return looped.pass === 0
    ? title
    : t("tasks.run.step.numbered", { step: title, number: looped.pass });
}
