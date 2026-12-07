import { useEffect } from "react";
import { isEditing } from "../app/focus.ts";

export type ShellShortcutHandlers = {
  readonly enabled: boolean;
  readonly onNewTask: () => void;
  readonly onSearch: () => void;
  readonly onToggleTheme: () => void;
};

export function searchShortcutHint(): string {
  return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
    ? "\u2318K"
    : "Ctrl+K";
}

export function useShellShortcuts(
  { enabled, onNewTask, onSearch, onToggleTheme }: ShellShortcutHandlers,
) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "k") {
        event.preventDefault();
        onSearch();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (isEditing(document.activeElement)) return;
      if (
        document.querySelector(
          "dialog[open], [aria-modal='true']:not(dialog)",
        )
      ) return;
      if (key === "c") {
        event.preventDefault();
        onNewTask();
      } else if (key === "l") {
        event.preventDefault();
        onToggleTheme();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, onNewTask, onSearch, onToggleTheme]);
}
