import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { VisuallyHidden } from "../atoms/VisuallyHidden.tsx";
import "../data.css";

export type CommandItem = {
  disabled?: boolean;
  id: string;
  group?: ReactNode;
  label: ReactNode;
  searchText?: string;
  shortcut?: string;
};
export type CommandProps = {
  emptyMessage?: ReactNode;
  inputLabel: string;
  items: CommandItem[];
  onRun?: (id: string) => void;
  onClose?: () => void;
  overlay?: boolean;
  onQueryChange?: (query: string) => void;
  open?: boolean;
  query?: string;
  scope?: ReactNode;
  variant?: "global" | "scoped";
};

export function Command(
  {
    emptyMessage = "No commands found.",
    inputLabel,
    items,
    onRun,
    onClose,
    onQueryChange,
    open = true,
    overlay = false,
    query,
    scope,
    variant = "global",
  }: CommandProps,
) {
  const [internalSearch, setInternalSearch] = useState("");
  const [focusWithin, setFocusWithin] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!overlay || !open) return;
    const opener = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [overlay, open]);
  const instanceId = useId();
  const listId = `${instanceId}-list`;
  const rowId = (id: string) => `${instanceId}-row-${id}`;
  const search = query ?? internalSearch;
  const visibleItems = search
    ? items.filter((item) =>
      (item.searchText ??
        (typeof item.label === "string" ? item.label : item.id))
        .toLocaleLowerCase().includes(search.toLocaleLowerCase())
    )
    : items;
  const enabledItems = visibleItems.filter((item) => !item.disabled);
  const active = enabledItems.find((item) => item.id === activeId) ??
    enabledItems[0];
  const moveActive = (step: 1 | -1, panel: HTMLElement, from: EventTarget) => {
    if (enabledItems.length === 0) return;
    const index = active ? enabledItems.indexOf(active) : 0;
    const next = (index + step + enabledItems.length) % enabledItems.length;
    const nextId = enabledItems[next].id;
    setActiveId(nextId);
    if (from instanceof HTMLButtonElement) {
      panel.querySelector<HTMLElement>(
        `button[data-command-id="${CSS.escape(nextId)}"]`,
      )?.focus();
    }
  };
  const resolvedState = focusWithin
    ? "focused"
    : visibleItems.length === 0
    ? "empty"
    : search
    ? "searching"
    : "open";
  if (!open) {
    return (
      <section
        aria-hidden="true"
        className={`ui-command ui-command--${variant}`}
        data-state="closed"
        data-variant={variant}
        data-ui-component="command"
        hidden
      />
    );
  }
  const panel = (
    <section
      aria-label={scope ? `${scope} commands` : "Commands"}
      aria-modal={overlay || undefined}
      className={`ui-command ui-command--${variant}`}
      data-state={resolvedState}
      data-variant={variant}
      data-ui-component="command"
      role="dialog"
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
          setFocusWithin(false);
        }
      }}
      onFocusCapture={() => setFocusWithin(true)}
      onKeyDown={(event) => {
        if (overlay && event.key === "Escape") {
          event.preventDefault();
          onClose?.();
        } else if (overlay && event.key === "Tab") {
          const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
            "input, button:not(:disabled)",
          );
          const first = focusable.item(0);
          const last = focusable.item(focusable.length - 1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          moveActive(
            event.key === "ArrowDown" ? 1 : -1,
            event.currentTarget,
            event.target,
          );
        } else if (
          event.key === "Enter" && active &&
          event.target instanceof HTMLInputElement
        ) {
          event.preventDefault();
          onRun?.(active.id);
        }
      }}
    >
      <label>
        <VisuallyHidden>{inputLabel}</VisuallyHidden>
        <input
          aria-activedescendant={active ? rowId(active.id) : undefined}
          aria-controls={listId}
          aria-expanded="true"
          aria-label={inputLabel}
          placeholder={inputLabel}
          autoComplete="off"
          ref={inputRef}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setActiveId(null);
            if (query === undefined) setInternalSearch(next);
            onQueryChange?.(next);
          }}
          role="combobox"
          type="search"
          value={search}
        />
      </label>
      {scope ? <p className="ui-command__scope">{scope}</p> : null}
      <ul id={listId}>
        {visibleItems.length
          ? visibleItems.map((item, index) => (
            <Fragment key={item.id}>
              {item.group && item.group !== visibleItems[index - 1]?.group
                ? <li className="ui-command__group">{item.group}</li>
                : null}
              <li>
                <button
                  data-active={item.id === active?.id || undefined}
                  data-command-id={item.id}
                  id={rowId(item.id)}
                  disabled={item.disabled}
                  onClick={() => onRun?.(item.id)}
                  onFocus={() => setActiveId(item.id)}
                  onMouseEnter={() => setActiveId(item.id)}
                  type="button"
                >
                  {item.label}
                  {item.shortcut
                    ? (
                      <kbd className="ui-command__shortcut">
                        {item.shortcut}
                      </kbd>
                    )
                    : null}
                </button>
              </li>
            </Fragment>
          ))
          : <li>{emptyMessage}</li>}
      </ul>
    </section>
  );
  return overlay
    ? (
      <div
        className="ui-command-overlay"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose?.();
        }}
      >
        {panel}
      </div>
    )
    : panel;
}
