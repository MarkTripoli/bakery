import { Fragment, type ReactNode, useState } from "react";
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
    onQueryChange,
    open = true,
    query,
    scope,
    variant = "global",
  }: CommandProps,
) {
  const [internalSearch, setInternalSearch] = useState("");
  const [focusWithin, setFocusWithin] = useState(false);
  const search = query ?? internalSearch;
  const visibleItems = search
    ? items.filter((item) =>
      (item.searchText ??
        (typeof item.label === "string" ? item.label : item.id))
        .toLocaleLowerCase().includes(search.toLocaleLowerCase())
    )
    : items;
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
  return (
    <section
      aria-label={scope ? `${scope} commands` : "Commands"}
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
    >
      <label>
        <VisuallyHidden>{inputLabel}</VisuallyHidden>
        <input
          aria-label={inputLabel}
          placeholder={inputLabel}
          autoComplete="off"
          onChange={(event) => {
            const next = event.currentTarget.value;
            if (query === undefined) setInternalSearch(next);
            onQueryChange?.(next);
          }}
          type="search"
          value={search}
        />
      </label>
      {scope ? <p className="ui-command__scope">{scope}</p> : null}
      <ul>
        {visibleItems.length
          ? visibleItems.map((item, index) => (
            <Fragment key={item.id}>
              {item.group && item.group !== visibleItems[index - 1]?.group
                ? <li className="ui-command__group">{item.group}</li>
                : null}
              <li>
                <button
                  data-active={index === 0 || undefined}
                  disabled={item.disabled}
                  onClick={() => onRun?.(item.id)}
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
}
