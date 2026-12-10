import type {
  PreviewStartResponse,
  RepositoryPreviewCommandResponse,
} from "../../api/client.ts";
import {
  type DefaultRead,
  defaultReadOf,
  effectiveCommandOf,
} from "../projects/preview-command-state.ts";

export type PreviewPanel =
  | { readonly kind: "loading" }
  | { readonly kind: "loadFailed" }
  | { readonly kind: "noRepository" }
  | { readonly kind: "noCommand"; readonly defaultRead: DefaultRead }
  | { readonly kind: "idle"; readonly command: string }
  | { readonly kind: "starting"; readonly start: PreviewStartResponse }
  | { readonly kind: "ready"; readonly start: PreviewStartResponse }
  | { readonly kind: "offline"; readonly start: PreviewStartResponse }
  | { readonly kind: "portNotFound"; readonly start: PreviewStartResponse }
  | { readonly kind: "exited"; readonly start: PreviewStartResponse }
  | { readonly kind: "failed"; readonly start: PreviewStartResponse };

export type PreviewReads = Readonly<{
  hasRepository: boolean;
  start: PreviewStartResponse | null | undefined;
  startFailed: boolean;
  command: RepositoryPreviewCommandResponse | undefined;
  commandFailed: boolean;
}>;

export const PREVIEW_PORT_WAIT_SECONDS = 60;

export function previewPanelOf(reads: PreviewReads): PreviewPanel {
  if (!reads.hasRepository) return { kind: "noRepository" };
  const { start } = reads;
  if (start?.status === "starting") return { kind: "starting", start };
  if (start?.status === "ready") return { kind: "ready", start };
  if (start?.status === "failed") {
    switch (start.failureCode) {
      case "machine_offline":
        return { kind: "offline", start };
      case "port_not_found":
        return { kind: "portNotFound", start };
      case "command_exited":
        return { kind: "exited", start };
      default:
        return { kind: "failed", start };
    }
  }
  if (reads.startFailed) return { kind: "loadFailed" };
  if (start === undefined) return { kind: "loading" };
  if (reads.command === undefined) {
    return reads.commandFailed ? { kind: "loadFailed" } : { kind: "loading" };
  }
  const command = effectiveCommandOf(reads.command);
  return command === null
    ? { kind: "noCommand", defaultRead: defaultReadOf(reads.command) }
    : { kind: "idle", command };
}

export function pollsWhileStarting(
  start: PreviewStartResponse | null | undefined,
): boolean {
  return start?.status === "starting";
}

export function exitCodeOf(detail: string | null): number | null {
  const match = /\bcode (\d+)\b/.exec(detail ?? "");
  return match === null ? null : Number(match[1]);
}

export function lastLines(text: string, count: number): string {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines.slice(-count).join("\n");
}

export type PreviewWidth = "fit" | "laptop" | "phone";

export const PREVIEW_WIDTH_PIXELS: Readonly<
  Record<PreviewWidth, number | null>
> = { fit: null, laptop: 1280, phone: 390 };

export type PreviewStartFailure =
  | "machineOffline"
  | "notReady"
  | "archived"
  | "forbidden"
  | "offline"
  | "failed"
  | "stopFailed";

export function startFailureOf(
  status: number | null,
  reason: string | null,
  offline: boolean,
): PreviewStartFailure {
  if (offline) return "offline";
  if (status === 403) return "forbidden";
  switch (reason) {
    case "preview_machine_offline":
    case "preview_no_machine":
      return "machineOffline";
    case "preview_no_run":
    case "preview_no_commit":
    case "preview_no_repository":
      return "notReady";
    case "task_archived":
      return "archived";
    default:
      return "failed";
  }
}
