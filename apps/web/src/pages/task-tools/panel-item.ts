import { createContext, useContext } from "react";
import { TASK_TOOLS, type TaskTool } from "./tools.ts";

export type PanelItem =
  | Readonly<{ kind: "artifact"; id: string; version?: string }>
  | Readonly<{ kind: "file"; id: string }>
  | Readonly<{ kind: "task"; id: string }>
  | Readonly<{ kind: "workflow"; id: string }>
  | Readonly<{ kind: "machine"; id: string }>
  | Readonly<{ kind: "library"; id: string }>
  | Readonly<{ kind: "issue"; id: string }>;

export type PanelItemKind = PanelItem["kind"];

const KINDS: readonly PanelItemKind[] = [
  "artifact",
  "file",
  "task",
  "workflow",
  "machine",
  "library",
  "issue",
];

const SAFE_ID = /^[A-Za-z0-9._~-]{1,200}$/;

export const PANEL_ITEM_TOOL: Readonly<Record<PanelItemKind, TaskTool>> = {
  artifact: "artifacts",
  file: "artifacts",
  task: "related",
  workflow: "related",
  machine: "related",
  library: "related",
  issue: "related",
};

export function encodePanelItem(item: PanelItem): string {
  return item.kind === "artifact" && item.version !== undefined
    ? `artifact:${item.id}@${item.version}`
    : `${item.kind}:${item.id}`;
}

export function decodePanelItem(value: unknown): PanelItem | null {
  if (typeof value !== "string") return null;
  const colon = value.indexOf(":");
  if (colon < 1) return null;
  const kind = KINDS.find((candidate) => candidate === value.slice(0, colon));
  if (kind === undefined) return null;
  const rest = value.slice(colon + 1);
  if (kind === "artifact") {
    const [id = "", version] = rest.split("@");
    if (!SAFE_ID.test(id)) return null;
    if (version !== undefined && !SAFE_ID.test(version)) return null;
    return version === undefined ? { kind, id } : { kind, id, version };
  }
  return SAFE_ID.test(rest) ? { kind, id: rest } : null;
}

export function decodeTaskTool(value: unknown): TaskTool | null {
  return TASK_TOOLS.find((tool) => tool === value) ?? null;
}

export type TaskPanelSearch = Readonly<{ tool?: TaskTool; item?: string }>;

export function taskPanelSearch(
  search: Record<string, unknown>,
): TaskPanelSearch {
  const tool = decodeTaskTool(search.tool);
  const item = decodePanelItem(search.item);
  return {
    ...(tool === null ? {} : { tool }),
    ...(tool === null || item === null ? {} : { item: encodePanelItem(item) }),
  };
}

export const OpenInPanel = createContext<((item: PanelItem) => void) | null>(
  null,
);

export function useOpenInPanel() {
  return useContext(OpenInPanel);
}
