import { useSyncExternalStore } from "react";
import { type AddAnswers, initialAddAnswers } from "./machine-add.ts";

const STORAGE_KEY = "bakery.machine-add.answers";

const listeners = new Set<() => void>();

function parseAnswers(raw: string | null): AddAnswers | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { name, slots } = value as Record<string, unknown>;
  if (typeof name !== "string" || typeof slots !== "string") return null;
  return { name, slots };
}

function loadAnswers(): AddAnswers {
  try {
    return parseAnswers(
      globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? null,
    ) ??
      initialAddAnswers;
  } catch {
    return initialAddAnswers;
  }
}

function saveAnswers(answers: AddAnswers): boolean {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(answers));
    return true;
  } catch {
    return false;
  }
}

let sharedAnswers: AddAnswers = loadAnswers();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readSharedAnswers(): AddAnswers {
  return sharedAnswers;
}

function writeSharedAnswers(next: AddAnswers): void {
  sharedAnswers = next;
  saveAnswers(next);
  for (const listener of [...listeners]) listener();
}

export function useSharedAddAnswers(): readonly [
  AddAnswers,
  (next: AddAnswers) => void,
] {
  const answers = useSyncExternalStore(
    subscribe,
    readSharedAnswers,
    readSharedAnswers,
  );
  return [answers, writeSharedAnswers];
}
