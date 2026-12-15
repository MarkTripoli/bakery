import {
  type ClipboardEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type PromptChip,
  type PromptChipCardLabels,
  type PromptMenu,
  type PromptMenuItem,
  type PromptSegment,
  type PromptTrigger,
  ProviderMark,
  type TaskComposerPrompt,
} from "@bakery/ui";
import {
  CHIP_FRAME,
  CHIP_HOST,
  CHIP_UNREADABLE,
  ChipContent,
  chipIcon,
  isUnreadableChip,
} from "@/components/brief-editor";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type OpenCard = Readonly<{
  host: HTMLElement;
  anchor: DOMRect;
}>;

type OpenMenu = Readonly<{
  trigger: PromptTrigger;
  query: string;
  node: Text;
  start: number;
  end: number;
  anchor: DOMRect;
}>;

const POPOVER =
  "fixed top-0 left-0 z-50 box-border flex max-w-full flex-col rounded-lg bg-popover font-sans text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden";
const QUIET = "text-xs text-muted-foreground";
const TOUCH = "pointer-coarse:h-11";
const EDITOR =
  "block min-h-32 min-w-0 cursor-text bg-transparent px-4 pt-4 pb-2 font-sans text-sm leading-6 whitespace-pre-wrap text-foreground outline-none [overflow-wrap:anywhere] data-[empty=true]:before:pointer-events-none data-[empty=true]:before:absolute data-[empty=true]:before:text-muted-foreground data-[empty=true]:before:content-[attr(data-placeholder)]";

function ItemIcon({ glyph }: { glyph: PromptChip["glyph"] }) {
  const Icon = chipIcon(glyph);
  return <Icon aria-hidden="true" className="size-4 shrink-0" />;
}

const MARKER = /\[ref:(\d+)\]/g;
const LITERAL_MARKER = "[ref\u200b:";
const TRIGGER_AT_CARET = /(^|[\s ])([/@])([^\s /@]{0,30})$/;
const MENU_GAP = 6;
const SCREEN_EDGE = 16;
const PHONE_WIDTH = 640;

function chipHost(key: string): HTMLElement {
  const host = globalThis.document.createElement("span");
  host.contentEditable = "false";
  host.dataset.chipKey = key;
  host.className = CHIP_HOST + " group/chip";
  return host;
}

function endMarker(): HTMLElement {
  const end = globalThis.document.createElement("br");
  end.dataset.promptEnd = "true";
  return end;
}

function isEnd(node: Node): boolean {
  return node instanceof HTMLElement && node.dataset.promptEnd !== undefined;
}

function chipKeyOf(node: Node): string | undefined {
  return node instanceof HTMLElement ? node.dataset.chipKey : undefined;
}

function serialize(box: HTMLElement): { value: string; keys: string[] } {
  const keys: string[] = [];
  let value = "";
  const walk = (node: Node) => {
    const key = chipKeyOf(node);
    if (node instanceof Text) {
      value += node.data.replaceAll("\u00a0", " ").replaceAll(
        "[ref:",
        LITERAL_MARKER,
      );
    } else if (key !== undefined) {
      keys.push(key);
      value += "[ref:" + keys.length + "]";
    } else if (isEnd(node)) {
      return;
    } else if (node instanceof HTMLBRElement) {
      value += "\n";
    } else if (node instanceof HTMLElement) {
      if (value !== "" && !value.endsWith("\n")) value += "\n";
      node.childNodes.forEach(walk);
    }
  };
  box.childNodes.forEach(walk);
  return { value, keys };
}

function seed(
  box: HTMLElement,
  value: string,
  chips: readonly PromptChip[],
): void {
  box.replaceChildren();
  let from = 0;
  for (const found of value.matchAll(MARKER)) {
    const chip = chips[Number(found[1]) - 1];
    if (chip === undefined) continue;
    if (found.index > from) {
      box.append(
        globalThis.document.createTextNode(value.slice(from, found.index)),
      );
    }
    box.append(chipHost(chip.key));
    from = found.index + found[0].length;
  }
  if (from < value.length) {
    box.append(globalThis.document.createTextNode(value.slice(from)));
  }
  box.append(endMarker());
}

function chipsOf(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>("[data-chip-key]"));
}

function caretAfter(node: Node): void {
  const selection = globalThis.getSelection();
  const range = globalThis.document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function neighbour(box: HTMLElement, forward: boolean): Node | null {
  const selection = globalThis.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return null;
  const { startContainer: container, startOffset: offset } = selection
    .getRangeAt(0);
  let node: Node | null = null;
  if (container === box) {
    node = box.childNodes[forward ? offset : offset - 1] ?? null;
  } else if (container instanceof Text && box.contains(container)) {
    const length = container.data.length;
    if (forward ? offset === length : offset === 0) {
      node = forward ? container.nextSibling : container.previousSibling;
    }
  }
  while (node instanceof Text && node.data === "") {
    node = forward ? node.nextSibling : node.previousSibling;
  }
  return node;
}

function rangeHasChip(box: HTMLElement, range: Range): boolean {
  return chipsOf(box).some((host) => range.intersectsNode(host));
}

function deleteTextIn(box: HTMLElement, range: Range): void {
  const walker = globalThis.document.createTreeWalker(
    box,
    NodeFilter.SHOW_TEXT,
  );
  const hit: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (
      node instanceof Text && range.intersectsNode(node) &&
      node.parentElement?.closest("[data-chip-key]") === null
    ) {
      hit.push(node);
    }
  }
  const { startContainer, startOffset, endContainer, endOffset } = range;
  for (const node of hit) {
    const from = node === startContainer ? startOffset : 0;
    const to = node === endContainer ? endOffset : node.length;
    if (to > from) node.deleteData(from, to - from);
  }
  range.collapse(true);
  const selection = globalThis.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function placeMenu(menu: HTMLElement, anchor: DOMRect): void {
  const screenWidth = globalThis.document.documentElement.clientWidth;
  const phone = screenWidth < PHONE_WIDTH;
  const width = Math.min(
    phone ? screenWidth : menu.offsetWidth,
    screenWidth - SCREEN_EDGE * 2,
  );
  let left = phone ? SCREEN_EDGE : anchor.left;
  if (!phone && left + width > screenWidth - SCREEN_EDGE) {
    left = anchor.right - width;
  }
  left = Math.max(SCREEN_EDGE, left);
  const room = globalThis.innerHeight - anchor.bottom - MENU_GAP;
  const top = menu.offsetHeight > room && anchor.top > room
    ? anchor.top - MENU_GAP - menu.offsetHeight
    : anchor.bottom + MENU_GAP;
  menu.style.left = (phone ? left : Math.round(left)) + "px";
  menu.style.top = Math.round(top) + "px";
  menu.style.width = phone ? width + "px" : "";
}

function ChipBody(
  { chip, host, expanded, onOpen }: {
    chip: PromptChip;
    host: HTMLElement;
    expanded: boolean;
    onOpen?: (host: HTMLElement) => void;
  },
) {
  const unreadable = isUnreadableChip(chip);
  const selected = "group-data-[selected=true]/chip:border-ring";
  return chip.detail === undefined || onOpen === undefined
    ? (
      <span
        aria-label={chip.name}
        data-slot="prompt-chip"
        data-state={chip.state}
        role="img"
        className={cn(
          "box-border inline-flex items-center",
          CHIP_FRAME,
          selected,
          unreadable && CHIP_UNREADABLE,
        )}
      >
        <ChipContent chip={chip} />
      </span>
    )
    : (
      <Button
        aria-expanded={expanded}
        aria-haspopup="dialog"
        aria-label={chip.name}
        data-slot="prompt-chip"
        data-state={chip.state}
        onClick={() => onOpen(host)}
        size="xs"
        type="button"
        variant="outline"
        className={cn(
          CHIP_FRAME,
          "select-none hover:bg-accent",
          selected,
          unreadable && CHIP_UNREADABLE,
          unreadable && "hover:bg-amber-500/20",
        )}
      >
        <ChipContent chip={chip} />
      </Button>
    );
}

function ChipCard(
  { chip, anchor, labels, fixed, onClose, onEscape, onKeep, onRemove }: {
    chip: PromptChip;
    anchor: DOMRect;
    fixed: boolean;
    labels: PromptChipCardLabels;
    onClose: () => void;
    onEscape: () => void;
    onKeep: () => void;
    onRemove: () => void;
  },
) {
  const panel = useRef<HTMLDivElement>(null);
  const detail = chip.detail;
  useLayoutEffect(() => {
    if (panel.current !== null) placeMenu(panel.current, anchor);
  }, [anchor, chip]);
  useLayoutEffect(() => {
    (panel.current?.querySelector<HTMLElement>("button, a") ?? panel.current)
      ?.focus();
  }, []);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const target = event.target as Element;
      if (target.closest("[data-chip-key]") !== null) return;
      if (!panel.current?.contains(target)) onClose();
    };
    globalThis.document.addEventListener("mousedown", outside);
    globalThis.addEventListener("resize", onClose);
    return () => {
      globalThis.document.removeEventListener("mousedown", outside);
      globalThis.removeEventListener("resize", onClose);
    };
  }, [onClose]);
  if (detail === undefined) return null;
  return createPortal(
    <div
      aria-label={chip.name}
      data-slot="prompt-chip-card"
      className={cn(POPOVER, "w-80 gap-3 p-4")}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
      ref={panel}
      role="dialog"
      tabIndex={-1}
    >
      <div className="flex flex-col gap-1">
        <span className={QUIET}>{detail.kind}</span>
        <span className="font-medium [overflow-wrap:anywhere]">
          {detail.title ?? chip.label}
        </span>
        {detail.facts === undefined
          ? null
          : <span className={QUIET}>{detail.facts}</span>}
      </div>
      <div className="flex flex-col gap-1">
        <span className={QUIET}>{labels.gets}</span>
        <span>{detail.gets}</span>
        {detail.read === undefined
          ? null
          : (
            <span className={QUIET} title={detail.read.title}>
              {detail.read.text}
            </span>
          )}
      </div>
      <div className="flex flex-wrap gap-2">
        {detail.href === undefined
          ? null
          : (
            <Button asChild size="sm" variant="outline" className={TOUCH}>
              <a href={detail.href} rel="noopener noreferrer" target="_blank">
                {detail.open ?? labels.open}
              </a>
            </Button>
          )}
        {fixed || chip.source === undefined ? null : (
          <Button
            onClick={onKeep}
            size="sm"
            type="button"
            variant="outline"
            className={TOUCH}
          >
            {labels.keep}
          </Button>
        )}
        {fixed ? null : (
          <Button
            onClick={onRemove}
            size="sm"
            type="button"
            variant="outline"
            className={TOUCH}
          >
            {labels.remove}
          </Button>
        )}
      </div>
    </div>,
    globalThis.document.body,
  );
}

function PromptMenuPanel(
  { menu, open, active, listId, onHover, onPick }: {
    menu: PromptMenu;
    open: OpenMenu;
    active: number;
    listId: string;
    onHover: (index: number) => void;
    onPick: (item: PromptMenuItem) => void;
  },
) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (panel.current !== null) placeMenu(panel.current, open.anchor);
  }, [open.anchor, menu]);
  let index = -1;
  return createPortal(
    <div
      aria-label={menu.heading}
      data-slot="prompt-menu"
      role="region"
      className={cn(POPOVER, "w-140")}
      onMouseDown={(event) => event.preventDefault()}
      ref={panel}
    >
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-2 text-xs">
        <span className="font-mono text-foreground">{open.trigger}</span>
        <span className="text-muted-foreground">
          {open.query === ""
            ? null
            : (
              <span className="me-1 font-mono text-foreground">
                {open.query}
              </span>
            )}
          {menu.heading}
        </span>
      </div>
      <ul
        aria-label={menu.listLabel}
        className="m-0 max-h-76 list-none overflow-y-auto px-0 py-1"
        id={listId}
        role="listbox"
      >
        {menu.groups.map((group) => (
          <li key={group.label} role="presentation">
            <span className="block px-4 pt-2 pb-1 text-xs text-muted-foreground">
              {group.label}
            </span>
            <ul role="presentation" className="m-0 list-none p-0">
              {group.items.map((item) => {
                index += 1;
                const position = index;
                return (
                  <li
                    aria-disabled={item.disabled || undefined}
                    aria-selected={position === active}
                    className="group/item mx-2 flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm aria-disabled:cursor-default aria-disabled:text-muted-foreground aria-selected:bg-accent pointer-coarse:min-h-11"
                    id={listId + "-" + position}
                    key={item.id}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      if (!item.disabled) onPick(item);
                    }}
                    onMouseEnter={() => onHover(position)}
                    role="option"
                  >
                    {item.mark === undefined
                      ? <ItemIcon glyph={item.glyph} />
                      : (
                        <ProviderMark
                          name={item.mark.name}
                          provider={item.mark.provider}
                        />
                      )}
                    <span
                      className={cn(
                        "flex-none font-medium",
                        item.mono && "font-mono",
                      )}
                    >
                      {item.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground group-aria-selected/item:text-foreground">
                      {item.description}
                    </span>
                    <span
                      className={cn(
                        QUIET,
                        "flex-none group-aria-selected/item:text-foreground max-[743px]:hidden",
                      )}
                    >
                      {item.meta}
                    </span>
                    <span className={cn(QUIET, "flex-none")}>
                      {item.status}
                    </span>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
        {index < 0
          ? (
            <li
              className="p-4 text-sm text-muted-foreground"
              role="presentation"
            >
              {menu.empty}
            </li>
          )
          : null}
      </ul>
      <div
        className={cn(
          "flex items-center justify-between gap-2.5 border-t border-border px-4 py-2 text-xs text-muted-foreground",
          menu.footer === undefined && "max-[743px]:hidden",
        )}
      >
        {menu.footer === undefined ? <span /> : <span>{menu.footer}</span>}
        <span className="max-[743px]:hidden">{menu.keys}</span>
      </div>
    </div>,
    globalThis.document.body,
  );
}

export function PromptEditor(
  {
    id,
    label,
    placeholder,
    value,
    prompt,
    readOnly,
    describedBy,
    invalid,
    onSubmit,
    onFiles,
  }: {
    id: string;
    label: string;
    placeholder: string;
    value: string;
    prompt: TaskComposerPrompt;
    readOnly: boolean;
    describedBy?: string;
    invalid?: boolean;
    onSubmit: () => void;
    onFiles?: (files: readonly File[]) => void;
  },
) {
  const {
    chips,
    menu: menuFor,
    triggers,
    onChange,
    onQuery,
    card: labels,
    fixed = false,
  } = prompt;
  const box = useRef<HTMLDivElement>(null);
  const emitted = useRef<{ value: string; keys: string } | null>(null);
  const known = useRef(new Map<string, PromptChip>());
  const listId = useId();
  const [hosts, setHosts] = useState<readonly HTMLElement[]>([]);
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const dismissed = useRef<{ node: Text; start: number } | null>(null);
  const [active, setActive] = useState(0);
  const [card, setCard] = useState<OpenCard | null>(null);
  const [empty, setEmpty] = useState(value === "");

  for (const chip of chips) known.current.set(chip.key, chip);

  const refresh = useCallback(() => {
    const el = box.current;
    if (el === null) return;
    const last = el.lastChild;
    if (!(last instanceof HTMLElement && last.dataset.promptEnd)) {
      el.append(endMarker());
    }
    const read = serialize(el);
    setEmpty(read.value === "" && read.keys.length === 0);
    setHosts(chipsOf(el));
    return read;
  }, []);

  const emit = useCallback(() => {
    const read = refresh();
    if (read === undefined) return;
    emitted.current = { value: read.value, keys: read.keys.join("\n") };
    onChange(
      read.value,
      read.keys.flatMap((key) => {
        const chip = known.current.get(key);
        return chip === undefined ? [] : [chip];
      }),
    );
  }, [onChange, refresh]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    const keys = chips.map((chip) => chip.key).join("\n");
    const same = emitted.current?.value === value &&
      (emitted.current.keys === keys || !value.includes("[ref:"));
    if (same) return;
    seed(el, value, chips);
    emitted.current = null;
    refresh();
  }, [value, chips, refresh]);

  const detect = useCallback(() => {
    const selection = globalThis.getSelection();
    const el = box.current;
    if (!selection?.rangeCount || el === null || !selection.isCollapsed) {
      return setOpen(null);
    }
    const range = selection.getRangeAt(0);
    const node = range.startContainer;
    if (!(node instanceof Text) || !el.contains(node)) return setOpen(null);
    const before = node.data.slice(0, range.startOffset);
    const found = TRIGGER_AT_CARET.exec(before);
    const trigger = found?.[2] as PromptTrigger | undefined;
    if (
      found === null || trigger === undefined || !triggers.includes(trigger)
    ) {
      dismissed.current = null;
      return setOpen(null);
    }
    const start = range.startOffset - found[3].length - 1;
    if (
      dismissed.current?.node === node && dismissed.current.start === start
    ) {
      return setOpen(null);
    }
    dismissed.current = null;
    const mark = globalThis.document.createRange();
    mark.setStart(node, start);
    mark.setEnd(node, start + 1);
    const rect = mark.getBoundingClientRect();
    const anchor = rect.width === 0 && rect.height === 0
      ? el.getBoundingClientRect()
      : rect;
    setOpen((was) => {
      if (was === null || was.trigger !== trigger || was.query !== found[3]) {
        setActive(0);
      }
      return {
        trigger,
        query: found[3],
        node,
        start,
        end: range.startOffset,
        anchor,
      };
    });
  }, [triggers]);

  useEffect(() => {
    globalThis.document.addEventListener("selectionchange", detect);
    globalThis.addEventListener("resize", detect);
    globalThis.addEventListener("scroll", detect, true);
    return () => {
      globalThis.document.removeEventListener("selectionchange", detect);
      globalThis.removeEventListener("resize", detect);
      globalThis.removeEventListener("scroll", detect, true);
    };
  }, [detect]);

  const queryTrigger = open?.trigger ?? null;
  const queryText = open?.query ?? "";
  useEffect(() => {
    onQuery?.(queryTrigger, queryText);
  }, [onQuery, queryTrigger, queryText]);

  const menu = open === null ? null : menuFor(open.trigger, open.query);
  const items = menu?.groups.flatMap((group) => group.items) ?? [];

  const clearSelected = () => {
    box.current?.querySelectorAll("[data-selected]").forEach((node) =>
      node.removeAttribute("data-selected")
    );
  };

  const pick = (item: PromptMenuItem) => {
    if (open === null || box.current === null) return;
    const chip = item.chip;
    if (chip === undefined) {
      setOpen(null);
      item.onSelect?.();
      return;
    }
    known.current.set(chip.key, chip);
    const range = globalThis.document.createRange();
    range.setStart(open.node, open.start);
    range.setEnd(open.node, open.end);
    range.deleteContents();
    const present = chipsOf(box.current).some((host) =>
      host.dataset.chipKey === chip.key
    );
    if (present) {
      range.collapse(true);
      globalThis.getSelection()?.removeAllRanges();
      globalThis.getSelection()?.addRange(range);
    } else {
      const space = globalThis.document.createTextNode(" ");
      range.insertNode(space);
      range.insertNode(chipHost(chip.key));
      caretAfter(space);
    }
    setOpen(null);
    emit();
  };

  const clearRange = (el: HTMLElement, range: Range) => {
    if (fixed) deleteTextIn(el, range);
    else range.deleteContents();
  };

  const insertText = (text: string) => {
    const selection = globalThis.getSelection();
    const el = box.current;
    if (!selection?.rangeCount || el === null) return;
    const range = selection.getRangeAt(0);
    clearRange(el, range);
    const node = globalThis.document.createTextNode(text);
    range.insertNode(node);
    caretAfter(node);
    emit();
    detect();
  };

  const insertSegments = (segments: readonly PromptSegment[]) => {
    const selection = globalThis.getSelection();
    if (!selection?.rangeCount || box.current === null) return;
    const range = selection.getRangeAt(0);
    clearRange(box.current, range);
    const fragment = globalThis.document.createDocumentFragment();
    for (const segment of segments) {
      if (typeof segment === "string") {
        fragment.append(globalThis.document.createTextNode(segment));
      } else {
        known.current.set(segment.key, segment);
        fragment.append(chipHost(segment.key));
      }
    }
    const last = fragment.lastChild;
    range.insertNode(fragment);
    if (last !== null) caretAfter(last);
    emit();
    detect();
  };

  const openCard = (host: HTMLElement) => {
    const chip = known.current.get(host.dataset.chipKey ?? "");
    if (chip?.detail === undefined) return;
    setCard({ host, anchor: host.getBoundingClientRect() });
  };

  const closeCard = useCallback(() => setCard(null), []);

  const dismissCard = () => {
    card?.host.querySelector<HTMLElement>("button")?.focus();
    setCard(null);
  };

  const cardChip = card === null
    ? undefined
    : known.current.get(card.host.dataset.chipKey ?? "");
  const cardOpen = card !== null && cardChip !== undefined &&
    box.current?.contains(card.host) === true;

  const keepAsLink = () => {
    if (card === null || cardChip?.source === undefined) return;
    card.host.replaceWith(globalThis.document.createTextNode(cardChip.source));
    setCard(null);
    emit();
    box.current?.focus();
  };

  const removeChip = () => {
    card?.host.remove();
    setCard(null);
    emit();
    box.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open !== null && menu !== null) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((now) =>
          (now + step + items.length) % Math.max(items.length, 1)
        );
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && menu.busy) {
        event.preventDefault();
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && items.length > 0) {
        event.preventDefault();
        const item = items[active];
        if (item && !item.disabled) pick(item);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dismissed.current = { node: open.node, start: open.start };
        setOpen(null);
        return;
      }
    }
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("[data-chip-key]") !== null
    ) {
      return;
    }
    const selected = box.current?.querySelector<HTMLElement>("[data-selected]");
    if (
      event.key === "Enter" && selected && labels !== undefined &&
      !event.metaKey && !event.ctrlKey
    ) {
      event.preventDefault();
      return openCard(selected);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) return onSubmit();
      return insertText("\n");
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      const target = neighbour(
        box.current as HTMLElement,
        event.key === "Delete",
      );
      if (target instanceof HTMLElement && target.dataset.chipKey) {
        event.preventDefault();
        if (fixed) return;
        if (target.dataset.selected) {
          target.remove();
          emit();
        } else {
          clearSelected();
          target.dataset.selected = "true";
        }
        return;
      }
    }
    clearSelected();
  };

  const guardActions = useRef({ insertText, emit });
  useEffect(() => {
    guardActions.current = { insertText, emit };
  });
  useEffect(() => {
    const el = box.current;
    if (el === null || !fixed || readOnly) return;
    const guard = (event: InputEvent) => {
      const selection = globalThis.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      const type = event.inputType;
      if (range.collapsed) {
        if (!type.startsWith("delete")) return;
        const target = neighbour(el, type.endsWith("Forward"));
        if (target instanceof HTMLElement && target.dataset.chipKey) {
          event.preventDefault();
        }
        return;
      }
      if (
        !(type.startsWith("delete") || type.startsWith("insert")) ||
        !rangeHasChip(el, range)
      ) {
        return;
      }
      event.preventDefault();
      deleteTextIn(el, range);
      if (event.data) guardActions.current.insertText(event.data);
      else guardActions.current.emit();
    };
    el.addEventListener("beforeinput", guard);
    return () => el.removeEventListener("beforeinput", guard);
  }, [fixed, readOnly]);

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const pasted = [...event.clipboardData.files];
    if (pasted.length > 0 && onFiles !== undefined) return onFiles(pasted);
    const text = event.clipboardData.getData("text/plain");
    if (text === "") return;
    const segments = prompt.paste?.(text) ?? null;
    if (segments === null) return insertText(text);
    insertSegments(segments);
  };

  return (
    <>
      <div
        aria-activedescendant={menu === null || items.length === 0
          ? undefined
          : listId + "-" + active}
        aria-controls={menu === null ? undefined : listId}
        aria-haspopup="listbox"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-label={label}
        aria-multiline="true"
        aria-placeholder={placeholder}
        aria-readonly={readOnly ? true : undefined}
        className={EDITOR}
        contentEditable={!readOnly}
        data-empty={empty ? "true" : undefined}
        data-placeholder={placeholder}
        data-slot="prompt-editor"
        id={id}
        onBlur={() => setOpen(null)}
        onInput={() => {
          clearSelected();
          emit();
          detect();
        }}
        onDrop={fixed ? (event) => event.preventDefault() : undefined}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        ref={box}
        role="textbox"
        spellCheck
        suppressContentEditableWarning
        tabIndex={0}
      />
      {hosts.map((host) => {
        const chip = known.current.get(host.dataset.chipKey ?? "");
        return chip === undefined ? null : createPortal(
          <ChipBody
            chip={chip}
            expanded={cardOpen && card?.host === host}
            host={host}
            onOpen={labels === undefined ? undefined : openCard}
          />,
          host,
          chip.key,
        );
      })}
      {cardOpen && card !== null && cardChip !== undefined &&
          labels !== undefined
        ? (
          <ChipCard
            anchor={card.anchor}
            chip={cardChip}
            fixed={fixed}
            labels={labels}
            onClose={closeCard}
            onEscape={dismissCard}
            onKeep={keepAsLink}
            onRemove={removeChip}
          />
        )
        : null}
      {open !== null && menu !== null
        ? (
          <PromptMenuPanel
            active={active}
            listId={listId}
            menu={menu}
            onHover={setActive}
            onPick={pick}
            open={open}
          />
        )
        : null}
    </>
  );
}
