import type { HTMLAttributes, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export type MentionPickerOption = {
  id: string;
  name: string;
  label: string;
  kind: "ready" | "gains";
  note?: string;
};

export type MentionPickerProps =
  & Omit<
    HTMLAttributes<HTMLDivElement>,
    "onSelect" | "className" | "style" | "data-state" | "data-ui-component"
  >
  & {
    listId: string;
    label: string;
    options: readonly MentionPickerOption[];
    activeId?: string | null;
    onChoose: (id: string) => void;
    state?: "options" | "loading" | "empty" | "error" | "limit";
    message?: ReactNode;
    retry?: { label: string; onRetry: () => void };
    onEnd?: () => void;
    footer?: ReactNode;
  };

export function mentionOptionId(listId: string, id: string): string {
  return `${listId}-${id}`;
}

function initialsOf(name: string): string {
  return name.split(/\s+/).map((word) => word[0]).join("").slice(0, 2)
    .toUpperCase();
}

export function MentionPicker(
  {
    activeId = null,
    footer,
    label,
    listId,
    message,
    onChoose,
    onEnd,
    options,
    retry,
    state = "options",
    ...props
  }: MentionPickerProps,
) {
  return (
    <div
      {...props}
      className="flex w-full flex-col gap-1 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
      data-state={state === "options" ? "default" : state}
      data-ui-component="mentionPicker"
      data-variant="default"
    >
      {state === "options"
        ? (
          <ul
            aria-label={label}
            className="flex max-h-64 flex-col overflow-y-auto"
            id={listId}
            onScroll={(event) => {
              const list = event.currentTarget;
              if (
                onEnd !== undefined &&
                list.scrollTop + list.clientHeight >= list.scrollHeight - 24
              ) onEnd();
            }}
            role="listbox"
          >
            {options.map((option) => {
              const initials = initialsOf(option.name);
              return (
                <li
                  aria-label={`${initials} ${option.label}`}
                  aria-selected={option.id === activeId}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted aria-selected:bg-muted"
                  data-kind={option.kind}
                  id={mentionOptionId(listId, option.id)}
                  key={option.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onChoose(option.id)}
                  role="option"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
                  >
                    {initials}
                  </span>{" "}
                  <span className="min-w-0 truncate">{option.name}</span>
                  {option.kind === "gains" && option.note !== undefined
                    ? (
                      <>
                        {" "}
                        <Badge
                          className="border-warning/40 text-warning"
                          variant="outline"
                        >
                          {option.note}
                        </Badge>
                      </>
                    )
                    : null}
                </li>
              );
            })}
          </ul>
        )
        : state === "loading"
        ? (
          <div aria-busy="true" className="flex flex-col gap-1 p-1">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        )
        : (
          <div
            className="flex items-center justify-between gap-2 px-2 py-1.5 text-muted-foreground"
            role="status"
          >
            <span>{message}</span>
            {state === "error" && retry !== undefined
              ? (
                <Button
                  onClick={retry.onRetry}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {retry.label}
                </Button>
              )
              : null}
          </div>
        )}
      {footer
        ? (
          <p className="border-t border-border px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            {footer}
          </p>
        )
        : null}
    </div>
  );
}
