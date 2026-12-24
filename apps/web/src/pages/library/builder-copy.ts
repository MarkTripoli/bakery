import type { MessageKey } from "@bakery/i18n";
import { WAIT_STEP } from "./builder-draft.ts";

export type FieldCopy = Readonly<{ label: MessageKey; empty: MessageKey }>;

export type ActionCopy = Readonly<{
  title: MessageKey;
  line: MessageKey;
  sentence: MessageKey;
  fields: Readonly<Record<string, FieldCopy>>;
}>;

export const BUILDER_COPY: Readonly<Record<string, ActionCopy>> = {
  "agent.freeform": {
    title: "library.builder.action.agentFreeform.title",
    line: "library.builder.action.agentFreeform.line",
    sentence: "library.builder.sentence.agentFreeform",
    fields: {
      prompt: {
        label: "library.builder.field.agentFreeform.prompt",
        empty: "library.builder.empty.agentFreeform.prompt",
      },
    },
  },
  "rpi.plan": {
    title: "library.builder.action.rpiPlan.title",
    line: "library.builder.action.rpiPlan.line",
    sentence: "library.builder.sentence.rpiPlan",
    fields: {
      designArtifact: {
        label: "library.builder.field.rpiPlan.designArtifact",
        empty: "library.builder.empty.rpiPlan.designArtifact",
      },
    },
  },
  "human.approval": {
    title: "library.builder.action.humanApproval.title",
    line: "library.builder.action.humanApproval.line",
    sentence: "library.builder.sentence.humanApproval",
    fields: {
      prompt: {
        label: "library.builder.field.humanApproval.prompt",
        empty: "library.builder.empty.humanApproval.prompt",
      },
    },
  },
  [WAIT_STEP]: {
    title: "library.builder.action.wait.title",
    line: "library.builder.action.wait.line",
    sentence: "library.builder.sentence.wait",
    fields: {
      duration: {
        label: "library.builder.field.wait.duration",
        empty: "library.builder.empty.wait.duration",
      },
    },
  },
};

export const FAILURE_COPY: Readonly<Record<string, MessageKey>> = {
  failed: "library.builder.failure.failed",
  canceled: "library.builder.failure.canceled",
  timed_out: "library.builder.failure.timedOut",
  needs_human: "library.builder.failure.needsHuman",
  paused: "library.builder.failure.paused",
};

export type SentencePart =
  | Readonly<{ kind: "words"; text: string }>
  | Readonly<{ kind: "field"; name: string }>;

const MARK = "%%";

export function fieldMark(name: string): string {
  return `${MARK}${name}${MARK}`;
}

export function sentenceParts(
  written: string,
  fields: readonly string[],
): readonly SentencePart[] {
  if (fields.length === 0) return [{ kind: "words", text: written }];
  const marks = new Map(fields.map((name) => [fieldMark(name), name]));
  const pattern = new RegExp(
    `(${
      [...marks.keys()].map((mark) =>
        mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      ).join("|")
    })`,
  );
  return written.split(pattern).flatMap((piece): SentencePart[] => {
    if (piece === "") return [];
    const name = marks.get(piece);
    return name === undefined
      ? [{ kind: "words", text: piece }]
      : [{ kind: "field", name }];
  });
}
