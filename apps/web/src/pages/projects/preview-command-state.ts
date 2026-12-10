import type { RepositoryPreviewCommandResponse } from "../../api/client.ts";

export const PREVIEW_COMMAND_LIMIT = 500;
export const PREVIEW_PORT_MIN = 1;
export const PREVIEW_PORT_MAX = 65535;

export type CommandProblem = "empty" | "multiline" | "tooLong";

export type PreviewCommandDraft = Readonly<{ command: string; port: string }>;

export type PreviewCommandPayload = Readonly<{
  command: string | null;
  port: number | null;
}>;

export type PreviewCommandLoadState = "loading" | "error" | "ready";

const LINE_BREAK = /[\r\n\u2028\u2029]/;
const DIGITS = /^[0-9]{1,5}$/;

export type DefaultRead = "read" | "unreadable" | "unseen";

export function defaultReadOf(
  saved: RepositoryPreviewCommandResponse,
): DefaultRead {
  if (saved.defaultObservedAt === null) return "unseen";
  return saved.defaultReadable ? "read" : "unreadable";
}

export function effectiveCommandOf(
  saved: RepositoryPreviewCommandResponse,
): string | null {
  return saved.commandSource === "custom"
    ? saved.command
    : saved.defaultCommand;
}

export function draftOf(
  saved: RepositoryPreviewCommandResponse,
): PreviewCommandDraft {
  return {
    command: effectiveCommandOf(saved) ?? "",
    port: saved.port === null ? "" : String(saved.port),
  };
}

export function commandProblem(
  text: string,
  defaultCommand: string | null,
): CommandProblem | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return defaultCommand === null ? "empty" : null;
  if (LINE_BREAK.test(trimmed)) return "multiline";
  if (trimmed.length > PREVIEW_COMMAND_LIMIT) return "tooLong";
  return null;
}

export function portProblem(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (!DIGITS.test(trimmed)) return true;
  const port = Number(trimmed);
  return port < PREVIEW_PORT_MIN || port > PREVIEW_PORT_MAX;
}

export function payloadOf(
  draft: PreviewCommandDraft,
  saved: RepositoryPreviewCommandResponse,
): PreviewCommandPayload {
  const trimmed = draft.command.trim();
  const port = draft.port.trim();
  return {
    command: trimmed.length === 0 || trimmed === saved.defaultCommand
      ? null
      : trimmed,
    port: port.length === 0 ? null : Number(port),
  };
}

export function resetsToDefault(
  payload: PreviewCommandPayload,
  saved: RepositoryPreviewCommandResponse,
): boolean {
  return saved.commandSource === "custom" && payload.command === null &&
    saved.defaultCommand !== null;
}

export function isChanged(
  draft: PreviewCommandDraft,
  saved: RepositoryPreviewCommandResponse,
): boolean {
  const next = payloadOf(draft, saved);
  const stored = saved.commandSource === "custom" ? saved.command : null;
  return next.command !== stored || next.port !== saved.port;
}

export function loadStateOf(
  read: Readonly<{
    isError: boolean;
    data: RepositoryPreviewCommandResponse | undefined;
  }>,
): PreviewCommandLoadState {
  if (read.data !== undefined) return "ready";
  return read.isError ? "error" : "loading";
}

export function refusedProblem(reason: string | null): CommandProblem | null {
  if (reason === "preview_command_empty") return "empty";
  if (reason === "preview_command_multiline") return "multiline";
  return null;
}
