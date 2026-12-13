import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { IconGlyph, type IconGlyphName } from "./atoms/IconGlyph.tsx";
import { ProviderMark } from "./atoms/ProviderMark.tsx";
import { Spinner } from "./atoms/Spinner.tsx";
import "./prompt-editor.css";

export type PromptChipState =
  | "looking"
  | "resolved"
  | "no_access"
  | "not_found"
  | "unavailable";

export type PromptChipDetail = Readonly<{
  kind: string;
  title?: string;
  facts?: string;
  gets: string;
  href?: string;
  open?: string;
  read?: Readonly<{ text: string; title: string }>;
}>;

export type PromptChip = Readonly<{
  key: string;
  type: string;
  label: string;
  name: string;
  glyph: IconGlyphName;
  mono?: boolean;
  state?: PromptChipState;
  source?: string;
  send?: Readonly<{ type: string; key: string }>;
  detail?: PromptChipDetail;
}>;

export type PromptChipCardLabels = Readonly<{
  gets: string;
  open: string;
  keep: string;
  remove: string;
}>;

export type PromptNotice = Readonly<{
  id: string;
  tone: "info" | "warning";
  text: string;
  action?: Readonly<{ label: string; onAction: () => void }>;
}>;

export type PromptSegment = string | PromptChip;

export type PromptMenuItem = Readonly<{
  id: string;
  label: string;
  description?: string;
  meta?: string;
  status?: string;
  glyph: IconGlyphName;
  mono?: boolean;
  disabled?: boolean;
  mark?: Readonly<{ provider: string; name: string }>;
  chip?: PromptChip;
  onSelect?: () => void;
}>;

export type PromptMenuGroup = Readonly<{
  label: string;
  items: readonly PromptMenuItem[];
}>;

export type PromptMenu = Readonly<{
  heading: string;
  listLabel: string;
  groups: readonly PromptMenuGroup[];
  empty: string;
  busy?: boolean;
  footer?: ReactNode;
  keys?: ReactNode;
}>;

export type PromptTrigger = "/" | "@";

export type TaskComposerPrompt = Readonly<{
  chips: readonly PromptChip[];
  menu: (trigger: PromptTrigger, query: string) => PromptMenu | null;
  triggers: readonly PromptTrigger[];
  onQuery?: (trigger: PromptTrigger | null, query: string) => void;
  paste?: (text: string) => readonly PromptSegment[] | null;
  card?: PromptChipCardLabels;
  fixed?: boolean;
  notices?: readonly PromptNotice[];
  hint?: ReactNode;
  onChange: (description: string, chips: readonly PromptChip[]) => void;
}>;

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
  host.className = "ui-prompt-chip";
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

function placeMenu(
  menu: HTMLElement,
  anchor: DOMRect,
): { left: number; top: number; width?: number } {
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
  return phone
    ? { left, top: Math.round(top), width }
    : { left: Math.round(left), top: Math.round(top) };
}

function ChipBody(
  { chip, host, expanded, onOpen }: {
    chip: PromptChip;
    host: HTMLElement;
    expanded: boolean;
    onOpen?: (host: HTMLElement) => void;
  },
) {
  const content = (
    <>
      {chip.state === "looking"
        ? <Spinner />
        : <IconGlyph name={chip.glyph} size="small" />}
      <span
        className="ui-prompt-chip__label"
        data-rail="truncation-allowed"
        data-mono={chip.mono ? "true" : undefined}
      >
        {chip.label}
      </span>
    </>
  );
  return chip.detail === undefined || onOpen === undefined
    ? (
      <span
        aria-label={chip.name}
        className="ui-prompt-chip__body"
        data-state={chip.state}
        role="img"
      >
        {content}
      </span>
    )
    : (
      <button
        aria-expanded={expanded}
        aria-haspopup="dialog"
        aria-label={chip.name}
        className="ui-prompt-chip__body"
        data-state={chip.state}
        onClick={() => onOpen(host)}
        type="button"
      >
        {content}
      </button>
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
  const [style, setStyle] = useState<
    { left: number; top: number; width?: number } | null
  >(null);
  const detail = chip.detail;
  useLayoutEffect(() => {
    if (panel.current) setStyle(placeMenu(panel.current, anchor));
  }, [anchor, chip]);
  const placed = style !== null;
  useEffect(() => {
    if (!placed) return;
    (panel.current?.querySelector<HTMLElement>("button, a") ?? panel.current)
      ?.focus();
  }, [placed]);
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
      className="ui-prompt-card"
      data-placed={style === null ? undefined : "true"}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
      ref={panel}
      role="dialog"
      style={style ?? undefined}
      tabIndex={-1}
    >
      <div className="ui-prompt-card__head">
        <span className="ui-prompt-card__kind">{detail.kind}</span>
        <span className="ui-prompt-card__title">
          {detail.title ?? chip.label}
        </span>
        {detail.facts === undefined
          ? null
          : <span className="ui-prompt-card__facts">{detail.facts}</span>}
      </div>
      <div className="ui-prompt-card__gets">
        <span className="ui-prompt-card__gets-label">{labels.gets}</span>
        <span>{detail.gets}</span>
        {detail.read === undefined
          ? null
          : (
            <span className="ui-prompt-card__read" title={detail.read.title}>
              {detail.read.text}
            </span>
          )}
      </div>
      <div className="ui-prompt-card__actions">
        {detail.href === undefined ? null : (
          <a
            className="ui-prompt-card__action"
            href={detail.href}
            rel="noopener noreferrer"
            target="_blank"
          >
            {detail.open ?? labels.open}
          </a>
        )}
        {fixed || chip.source === undefined ? null : (
          <button
            className="ui-prompt-card__action"
            onClick={onKeep}
            type="button"
          >
            {labels.keep}
          </button>
        )}
        {fixed ? null : (
          <button
            className="ui-prompt-card__action"
            onClick={onRemove}
            type="button"
          >
            {labels.remove}
          </button>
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
  const [style, setStyle] = useState<
    { left: number; top: number; width?: number } | null
  >(null);
  useLayoutEffect(() => {
    if (panel.current) setStyle(placeMenu(panel.current, open.anchor));
  }, [open.anchor, menu]);
  let index = -1;
  return createPortal(
    <div
      aria-label={menu.heading}
      className="ui-prompt-menu"
      role="region"
      data-placed={style === null ? undefined : "true"}
      onMouseDown={(event) => event.preventDefault()}
      ref={panel}
      style={style ?? undefined}
    >
      <div className="ui-prompt-menu__head">
        <span className="ui-prompt-menu__trigger">{open.trigger}</span>
        <span className="ui-prompt-menu__heading">
          {open.query === ""
            ? null
            : <span className="ui-prompt-menu__query">{open.query}</span>}
          {menu.heading}
        </span>
      </div>
      <ul
        aria-label={menu.listLabel}
        className="ui-prompt-menu__list"
        id={listId}
        role="listbox"
      >
        {menu.groups.map((group) => (
          <li key={group.label} role="presentation">
            <span className="ui-prompt-menu__group">{group.label}</span>
            <ul role="presentation">
              {group.items.map((item) => {
                index += 1;
                const position = index;
                return (
                  <li
                    aria-disabled={item.disabled || undefined}
                    aria-selected={position === active}
                    className="ui-prompt-menu__item"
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
                      ? <IconGlyph name={item.glyph} size="small" />
                      : (
                        <ProviderMark
                          name={item.mark.name}
                          provider={item.mark.provider}
                        />
                      )}
                    <span
                      className="ui-prompt-menu__label"
                      data-mono={item.mono ? "true" : undefined}
                    >
                      {item.label}
                    </span>
                    <span className="ui-prompt-menu__description">
                      {item.description}
                    </span>
                    <span className="ui-prompt-menu__meta">{item.meta}</span>
                    <span className="ui-prompt-menu__status">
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
            <li className="ui-prompt-menu__empty" role="presentation">
              {menu.empty}
            </li>
          )
          : null}
      </ul>
      <div className="ui-prompt-menu__foot">
        {menu.footer === undefined
          ? <span />
          : <span className="ui-prompt-menu__footer">{menu.footer}</span>}
        <span className="ui-prompt-menu__keys">{menu.keys}</span>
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
    surface = "composer",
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
    surface?: "composer" | "text" | "field";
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
        className={surface === "composer"
          ? "ui-task-composer__text ui-prompt-editor"
          : "ui-prompt-editor"}
        contentEditable={!readOnly}
        data-empty={empty ? "true" : undefined}
        data-placeholder={placeholder}
        data-surface={surface}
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
