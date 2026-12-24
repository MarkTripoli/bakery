import type { ApiFailure } from "../api/client.ts";
import { machineBadge } from "./machine-state.ts";
import {
  ENROLLMENT_CAPABILITIES,
  installState,
  parsedSlots,
} from "./machine-wizard.ts";

export const STILL_WAITING_AFTER_MS = 120_000;

export type AddAnswers = Readonly<{
  name: string;
  slots: string;
}>;

export const initialAddAnswers: AddAnswers = {
  name: "",
  slots: "1",
};

export const ADD_NAME_MAX = 200;

export type AddProblem = "nameTooLong" | "slotsInvalid";

export function addProblems(answers: AddAnswers): AddProblem[] {
  const problems: AddProblem[] = [];
  if (answers.name.trim().length > ADD_NAME_MAX) problems.push("nameTooLong");
  if (parsedSlots(answers.slots) === null) problems.push("slotsInvalid");
  return problems;
}

export function nameRefusal(failure: ApiFailure): string | null {
  if (failure.kind !== "problem") return null;
  if (failure.problem.code !== "VALIDATION_FAILED") return null;
  const issue = (failure.problem.issues ?? []).find((candidate) =>
    candidate.path === "/name" || candidate.path === "name"
  );
  return issue === undefined ? null : issue.message;
}

export type CommandInput = Readonly<{
  name?: string;
  capabilities: string[];
  slots: number;
}>;

export function commandInput(answers: AddAnswers): CommandInput | null {
  const slots = parsedSlots(answers.slots);
  if (addProblems(answers).length > 0 || slots === null) return null;
  const name = answers.name.trim();
  return {
    ...(name.length > 0 ? { name } : {}),
    capabilities: [...ENROLLMENT_CAPABILITIES],
    slots,
  };
}

export type AddProgress =
  | Readonly<{ kind: "waiting"; stillWaiting: boolean }>
  | Readonly<{ kind: "checking" }>
  | Readonly<{ kind: "ready" }>
  | Readonly<{ kind: "attention" }>
  | Readonly<{ kind: "expired" }>
  | Readonly<{ kind: "canceled" }>;

type WorkerFacts = Parameters<typeof machineBadge>[0];

export function addProgress(options: {
  enrollment: { state: string; expiresAt: string };
  worker: WorkerFacts | null;
  now: number;
  waitingSince: number;
}): AddProgress {
  const { enrollment, worker, now, waitingSince } = options;
  const state = installState(enrollment, now);
  if (state === "expired" || state === "canceled") return { kind: state };
  if (state === "waiting") {
    return {
      kind: "waiting",
      stillWaiting: now - waitingSince >= STILL_WAITING_AFTER_MS,
    };
  }
  if (worker === null) return { kind: "checking" };
  const badge = machineBadge({ ...worker, signedOutAgentKeys: [] });
  if (badge === "ready") return { kind: "ready" };
  if (badge === "needsAttention") return { kind: "attention" };
  return { kind: "checking" };
}

export function clockText(expiresAt: string, now: number): string {
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  const minutes = Math.floor(left / 60);
  const seconds = String(left % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}
