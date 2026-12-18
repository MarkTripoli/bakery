import { cn } from "cn";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  pickerSections,
  type StepPickerGroup,
  type StepPickerItem,
} from "./picker-sections.ts";

export type { StepPickerGroup, StepPickerItem };

export type StepPickerLabels = Readonly<{
  search: string;
  all: string;
  none: string;
  close: string;
  suggested: string;
  move: string;
  add: string;
  chips: string;
}>;

export type StepPickerProps = Readonly<{
  heading?: ReactNode;
  notice?: ReactNode;
  items: readonly StepPickerItem[];
  groups: readonly StepPickerGroup[];
  suggested: readonly string[];
  labels: StepPickerLabels;
  onPick: (id: string) => void;
  onClose: () => void;
}>;

export function StepPicker(
  { groups, heading, items, labels, notice, onClose, onPick, suggested }:
    StepPickerProps,
) {
  const base = useId();
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const sections = useMemo(
    () =>
      pickerSections(items, groups, suggested, query, chip, labels.suggested),
    [items, groups, suggested, query, chip, labels.suggested],
  );
  const flat = useMemo(
    () => sections.flatMap((section) => section.items),
    [sections],
  );
  const shown = Math.min(active, Math.max(flat.length - 1, 0));
  const optionId = (id: string) => `${base}-${id}`;

  const [fade, setFade] = useState({ top: false, bottom: false });
  const list = useRef<HTMLDivElement | null>(null);
  const measure = useCallback((node: HTMLElement | null) => {
    if (node === null) return;
    const { scrollTop, clientHeight, scrollHeight } = node;
    const top = scrollTop > 0;
    const bottom = scrollTop + clientHeight < scrollHeight - 1;
    setFade((was) =>
      was.top === top && was.bottom === bottom ? was : { top, bottom }
    );
  }, []);
  useEffect(() => measure(list.current), [measure, query, chip]);
  const watch = useRef<ResizeObserver | null>(null);
  const setList = useCallback((node: HTMLDivElement | null) => {
    watch.current?.disconnect();
    watch.current = null;
    list.current = node;
    measure(node);
    if (node !== null && typeof ResizeObserver !== "undefined") {
      watch.current = new ResizeObserver(() => measure(node));
      watch.current.observe(node);
    }
  }, [measure]);

  const press = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (shown + step + flat.length) % flat.length;
      setActive(next);
      const target = flat[next];
      if (target === undefined) return;
      globalThis.document.getElementById(optionId(target.id))
        ?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Enter") {
      const picked = flat[shown];
      if (picked === undefined) return;
      event.preventDefault();
      onPick(picked.id);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const chips = [
    { id: null, label: labels.all },
    ...groups.filter((group) => items.some((item) => item.group === group.id))
      .map((group) => ({
        id: group.id as string | null,
        label: group.label,
      })),
  ];

  return (
    <div
      className="flex max-h-full min-h-0 flex-col gap-3"
      data-testid="step-picker"
    >
      {heading === undefined ? null : (
        <div
          className="flex shrink-0 items-center gap-2"
          data-picker-heading="true"
        >
          <p className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
            {heading}
          </p>
          <Button
            aria-label={labels.close}
            className="pointer-coarse:size-11"
            onClick={onClose}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      )}
      {notice === undefined ? null : (
        <p
          className="shrink-0 text-sm text-foreground/70"
          data-variant="muted"
        >
          {notice}
        </p>
      )}
      <div className="relative flex min-w-0 shrink-0 items-center">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-activedescendant={flat[shown] === undefined
            ? undefined
            : optionId(flat[shown].id)}
          aria-controls={`${base}-list`}
          aria-label={labels.search}
          autoFocus
          className="pl-8 pointer-coarse:h-11"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={press}
          placeholder={labels.search}
          type="search"
          value={query}
        />
      </div>
      {chips.length > 2 && (
        <div
          aria-label={labels.chips}
          className="-mx-1 flex shrink-0 gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]"
          data-picker-chips="true"
          role="group"
        >
          {chips.map((one) => (
            <Button
              aria-pressed={chip === one.id}
              className={cn(
                "h-7 shrink-0 rounded-full px-3 text-xs whitespace-nowrap pointer-coarse:h-9",
                chip === one.id
                  ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                  : "bg-muted text-muted-foreground ring-1 ring-border ring-inset",
              )}
              data-picker-chip={one.id ?? "all"}
              key={one.id ?? "all"}
              onClick={() => {
                setChip(one.id);
                setActive(0);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {one.label}
            </Button>
          ))}
        </div>
      )}
      <div
        aria-label={labels.search}
        className="flex min-h-24 flex-[0_1_auto] flex-col gap-1 overflow-y-auto data-[picker-fade-bottom=true]:[mask-image:linear-gradient(to_bottom,black_calc(100%-var(--space-6)),transparent)] data-[picker-fade-top=true]:[mask-image:linear-gradient(to_bottom,transparent,black_var(--space-6))] data-[picker-fade-top=true]:data-[picker-fade-bottom=true]:[mask-image:linear-gradient(to_bottom,transparent,black_var(--space-6),black_calc(100%-var(--space-6)),transparent)]"
        data-picker-fade-bottom={fade.bottom ? "true" : undefined}
        data-picker-fade-top={fade.top ? "true" : undefined}
        data-picker-list="true"
        id={`${base}-list`}
        onScroll={(event) => measure(event.currentTarget)}
        ref={setList}
        role="listbox"
        tabIndex={-1}
      >
        {flat.length === 0
          ? (
            <p className="text-sm text-foreground/70" data-variant="muted">
              {labels.none}
            </p>
          )
          : sections.map((section) => (
            <div
              aria-label={section.label}
              className="flex flex-col"
              data-picker-group={section.id}
              key={section.id}
              role="group"
            >
              <p
                aria-hidden="true"
                className="px-2 pt-2 pb-1 text-[0.6875rem] tracking-[0.08em] text-muted-foreground uppercase"
              >
                {section.label}
              </p>
              {section.items.map((item) => {
                const on = flat[shown]?.id === item.id;
                return (
                  <Button
                    aria-selected={on}
                    className={cn(
                      "h-auto min-h-11 justify-start gap-3 px-2 py-1.5 text-left font-normal whitespace-normal",
                      on && "bg-muted",
                    )}
                    data-active={on ? "true" : undefined}
                    data-pick-step={item.id}
                    id={optionId(item.id)}
                    key={item.id}
                    onClick={() => onPick(item.id)}
                    onMouseMove={() => {
                      const at = flat.indexOf(item);
                      if (at !== shown) setActive(at);
                    }}
                    role="option"
                    tabIndex={-1}
                    type="button"
                    variant="ghost"
                  >
                    {item.icon === undefined ? null : (
                      <span
                        aria-hidden="true"
                        className="inline-flex size-7 flex-none items-center justify-center rounded-md bg-muted text-muted-foreground ring-1 ring-border ring-inset"
                      >
                        {item.icon}
                      </span>
                    )}
                    <span
                      className="flex min-w-0 flex-col"
                      data-pick-body="true"
                    >
                      <span
                        className="text-sm font-medium"
                        data-pick-title="true"
                      >
                        {item.title}
                      </span>
                      {item.line === undefined ? null : (
                        <span
                          className="text-xs text-muted-foreground"
                          data-pick-line="true"
                        >
                          {item.line}
                        </span>
                      )}
                    </span>
                  </Button>
                );
              })}
            </div>
          ))}
      </div>
      <p
        className="flex shrink-0 items-center gap-3 border-t border-border pt-2 text-xs text-muted-foreground pointer-coarse:hidden"
        data-picker-keys="true"
      >
        <span>{labels.move}</span>
        <span>{labels.add}</span>
      </p>
    </div>
  );
}
