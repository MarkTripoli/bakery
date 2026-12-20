import { useSyncExternalStore } from "react";
import { type AddAnswers, initialAddAnswers } from "./machine-add.ts";

const STORAGE_KEY = "bakery.machine-add.answers";

type Draft = { organizationId: string; answers: AddAnswers };

const listeners = new Set<() => void>();

function parseDraft(raw: string | null): Draft | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { organizationId, name, slots } = value as Record<string, unknown>;
  if (
    typeof organizationId !== "string" || typeof name !== "string" ||
    typeof slots !== "string"
  ) return null;
  return { organizationId, answers: { name, slots } };
}

function loadDraft(): Draft | null {
  try {
    return parseDraft(globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return null;
  }
}

function storeDraft(next: Draft | null): void {
  try {
    if (next === null) globalThis.sessionStorage?.removeItem(STORAGE_KEY);
    else {
      globalThis.sessionStorage?.setItem(
        STORAGE_KEY,
        JSON.stringify({
          organizationId: next.organizationId,
          ...next.answers,
        }),
      );
    }
  } catch {
    return;
  }
}

let sharedDraft: Draft | null = loadDraft();

function publish(next: Draft | null): void {
  sharedDraft = next;
  storeDraft(next);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function answersFor(organizationId: string | null | undefined): AddAnswers {
  return organizationId &&
      sharedDraft?.organizationId === organizationId
    ? sharedDraft.answers
    : initialAddAnswers;
}

export function clearSharedAddAnswers(): void {
  publish(null);
}

export function useSharedAddAnswers(
  organizationId: string | null | undefined,
): readonly [AddAnswers, (next: AddAnswers) => void] {
  const read = () => answersFor(organizationId);
  const answers = useSyncExternalStore(subscribe, read, read);
  const setAnswers = (next: AddAnswers) => {
    if (organizationId) publish({ organizationId, answers: next });
  };
  return [answers, setAnswers];
}
