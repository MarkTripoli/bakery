import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type CommandItem = {
  readonly id: string;
  readonly group: string;
  readonly label: ReactNode;
  readonly searchText?: string;
  readonly shortcut?: string;
};

function matches(item: CommandItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return (item.searchText ?? String(item.label)).toLowerCase().includes(
    needle,
  );
}

export function CommandMenu(
  { emptyMessage, inputLabel, items, onClose, onQueryChange, onRun, query }: {
    readonly items: readonly CommandItem[];
    readonly query: string;
    readonly inputLabel: string;
    readonly emptyMessage: string;
    readonly onQueryChange: (query: string) => void;
    readonly onRun: (id: string) => void;
    readonly onClose: () => void;
  },
) {
  const listId = useId();
  const [active, setActive] = useState(0);
  const shown = items.filter((item) => matches(item, query));
  const current = Math.min(active, Math.max(shown.length - 1, 0));
  const optionId = (index: number) => `${listId}-${index}`;
  const groups = [...new Set(shown.map((item) => item.group))];
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (shown.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = shown[current];
      if (chosen) onRun(chosen.id);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay
          data-slot="command-overlay"
          className="bg-black/50 dark:bg-black/60"
        />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-slot="command-menu"
          className="fixed top-[20dvh] left-1/2 z-50 flex max-h-[60dvh] w-[min(35rem,calc(100dvw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-popover font-sans frost reduced-transparency:bg-background text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none"
        >
          <DialogPrimitive.Title className="sr-only">
            {inputLabel}
          </DialogPrimitive.Title>
          <Input
            aria-activedescendant={shown.length === 0
              ? undefined
              : optionId(current)}
            aria-autocomplete="list"
            aria-controls={listId}
            aria-expanded="true"
            aria-label={inputLabel}
            autoComplete="off"
            data-slot="command-input"
            className="h-11 w-full shrink-0 rounded-none border-0 border-b border-border bg-transparent px-4 text-sm text-foreground shadow-none outline-0 placeholder:text-muted-foreground focus-visible:border-border focus-visible:ring-0 md:text-sm dark:bg-transparent"
            onChange={(event) => {
              setActive(0);
              onQueryChange(event.target.value);
            }}
            onKeyDown={onKeyDown}
            placeholder={inputLabel}
            role="combobox"
            spellCheck={false}
            value={query}
          />
          <div
            aria-label={inputLabel}
            className="min-h-0 overflow-y-auto p-2"
            id={listId}
            role="listbox"
          >
            {shown.length === 0
              ? (
                <p
                  role="status"
                  className="m-0 px-2 py-3 text-sm text-muted-foreground"
                >
                  {emptyMessage}
                </p>
              )
              : groups.map((group) => (
                <div aria-label={group} key={group} role="group">
                  <p
                    aria-hidden="true"
                    className="m-0 px-2 pt-1.5 pb-1 text-xs text-muted-foreground"
                  >
                    {group}
                  </p>
                  <ul className="m-0 list-none p-0" role="presentation">
                    {shown.map((item, index) =>
                      item.group !== group
                        ? null
                        : (
                          <li key={item.id} role="presentation">
                            <Button
                              variant="ghost"
                              aria-selected={index === current}
                              className={cn(
                                "flex h-[2.125rem] w-full cursor-pointer items-center justify-between font-normal whitespace-normal active:not-aria-[haspopup]:translate-y-0 gap-3 rounded-md border-0 bg-transparent px-3 text-left text-sm text-foreground outline-none pointer-coarse:h-11",
                                index === current && "bg-muted",
                              )}
                              id={optionId(index)}
                              onClick={() => onRun(item.id)}
                              onMouseMove={() =>
                                setActive(index)}
                              role="option"
                              tabIndex={-1}
                              type="button"
                            >
                              <span className="min-w-0 truncate">
                                {item.label}
                              </span>
                              {item.shortcut
                                ? (
                                  <kbd className="shrink-0 rounded-sm border border-border px-1.5 font-sans text-xs text-muted-foreground">
                                    {item.shortcut}
                                  </kbd>
                                )
                                : null}
                            </Button>
                          </li>
                        )
                    )}
                  </ul>
                </div>
              ))}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
