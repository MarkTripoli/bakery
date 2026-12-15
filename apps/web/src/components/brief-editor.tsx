import {
  type ClipboardEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { PromptChip } from "@bakery/ui";
import {
  BookIcon,
  CircleDotIcon,
  FolderGitIcon,
  GitBranchIcon,
  LinkIcon,
  LoaderCircleIcon,
  LockIcon,
  type LucideIcon,
  PlugIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type BriefCardLabels = Readonly<{ gets: string; open: string }>;

export type BriefEditorProps = Readonly<{
  id: string;
  label: string;
  value: string;
  chips: readonly PromptChip[];
  card: BriefCardLabels;
  readOnly: boolean;
  surface: "text" | "field";
  describedBy?: string;
  onChange?: (text: string, chips: readonly PromptChip[]) => void;
}>;

type OpenCard = Readonly<{ host: HTMLElement; anchor: DOMRect }>;

const MARKER = /\[ref:(\d+)\]/g;
const LITERAL_MARKER = "[ref\u200b:";
const CARD_GAP = 6;
const SCREEN_EDGE = 16;
const PHONE_WIDTH = 640;
export const CHIP_HOST = "inline-block max-w-full align-baseline select-all";

const CHIP_ICON: Readonly<Record<string, LucideIcon>> = {
  issue: CircleDotIcon,
  branch: GitBranchIcon,
  plug: PlugIcon,
  repository: FolderGitIcon,
  book: BookIcon,
  lock: LockIcon,
  warning: TriangleAlertIcon,
};

const SURFACE = {
  text: "cursor-auto",
  field:
    "box-border max-h-80 min-h-16 w-full cursor-text overflow-y-auto rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30",
} as const;

export const CHIP_FRAME =
  "h-6 max-w-full gap-1.5 rounded-md border border-border bg-muted px-2 font-sans text-xs font-normal whitespace-nowrap text-foreground";

export const CHIP_UNREADABLE = "border-amber-500/40 bg-amber-500/10";

function chipHost(key: string): HTMLElement {
  const host = globalThis.document.createElement("span");
  host.contentEditable = "false";
  host.dataset.chipKey = key;
  host.className = CHIP_HOST;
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

function isChip(node: Node | null): boolean {
  return node !== null && chipKeyOf(node) !== undefined;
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

function placeCard(card: HTMLElement, anchor: DOMRect): void {
  const screenWidth = globalThis.document.documentElement.clientWidth;
  const phone = screenWidth < PHONE_WIDTH;
  const width = Math.min(
    phone ? screenWidth : card.offsetWidth,
    screenWidth - SCREEN_EDGE * 2,
  );
  let left = phone ? SCREEN_EDGE : anchor.left;
  if (!phone && left + width > screenWidth - SCREEN_EDGE) {
    left = anchor.right - width;
  }
  left = Math.max(SCREEN_EDGE, left);
  const room = globalThis.innerHeight - anchor.bottom - CARD_GAP;
  const top = card.offsetHeight > room && anchor.top > room
    ? anchor.top - CARD_GAP - card.offsetHeight
    : anchor.bottom + CARD_GAP;
  card.style.left = Math.round(left) + "px";
  card.style.top = Math.round(top) + "px";
  card.style.width = phone ? width + "px" : "";
}

export function chipIcon(glyph: PromptChip["glyph"]): LucideIcon {
  return CHIP_ICON[glyph] ?? LinkIcon;
}

export function isUnreadableChip(chip: PromptChip): boolean {
  return chip.state === "no_access" || chip.state === "not_found" ||
    chip.state === "unavailable";
}

export function ChipContent({ chip }: { chip: PromptChip }) {
  const Icon = chipIcon(chip.glyph);
  return (
    <>
      {chip.state === "looking"
        ? (
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-3 animate-spin"
          />
        )
        : <Icon aria-hidden="true" className="size-3 shrink-0" />}
      <span
        data-slot="brief-chip-label"
        className={cn("min-w-0 truncate", chip.mono && "font-mono")}
      >
        {chip.label}
      </span>
    </>
  );
}

function ChipBody(
  { chip, host, expanded, onOpen }: {
    chip: PromptChip;
    host: HTMLElement;
    expanded: boolean;
    onOpen: (host: HTMLElement) => void;
  },
) {
  const unreadable = isUnreadableChip(chip);
  return chip.detail === undefined
    ? (
      <span
        aria-label={chip.name}
        data-slot="brief-chip"
        data-state={chip.state}
        role="img"
        className={cn(
          "box-border inline-flex items-center",
          CHIP_FRAME,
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
        data-slot="brief-chip"
        data-state={chip.state}
        onClick={() => onOpen(host)}
        size="xs"
        type="button"
        variant="outline"
        className={cn(
          CHIP_FRAME,
          "hover:bg-accent",
          unreadable && CHIP_UNREADABLE,
          unreadable && "hover:bg-amber-500/20",
        )}
      >
        <ChipContent chip={chip} />
      </Button>
    );
}

function ChipCard(
  { chip, anchor, labels, onClose, onEscape }: {
    chip: PromptChip;
    anchor: DOMRect;
    labels: BriefCardLabels;
    onClose: () => void;
    onEscape: () => void;
  },
) {
  const panel = useRef<HTMLDivElement>(null);
  const detail = chip.detail;
  useLayoutEffect(() => {
    if (panel.current !== null) placeCard(panel.current, anchor);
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
      data-slot="brief-chip-card"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
      ref={panel}
      role="dialog"
      tabIndex={-1}
      className="fixed top-0 left-0 z-50 box-border flex w-80 max-w-full flex-col gap-3 rounded-lg bg-popover p-4 font-sans text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden"
    >
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{detail.kind}</span>
        <span className="font-medium [overflow-wrap:anywhere]">
          {detail.title ?? chip.label}
        </span>
        {detail.facts === undefined
          ? null
          : (
            <span className="text-xs text-muted-foreground">
              {detail.facts}
            </span>
          )}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{labels.gets}</span>
        <span>{detail.gets}</span>
        {detail.read === undefined ? null : (
          <span
            className="text-xs text-muted-foreground"
            title={detail.read.title}
          >
            {detail.read.text}
          </span>
        )}
      </div>
      {detail.href === undefined ? null : (
        <div className="flex flex-wrap gap-2">
          <Button
            asChild
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
          >
            <a href={detail.href} rel="noopener noreferrer" target="_blank">
              {detail.open ?? labels.open}
            </a>
          </Button>
        </div>
      )}
    </div>,
    globalThis.document.body,
  );
}

export function BriefEditor(
  {
    id,
    label,
    value,
    chips,
    card: labels,
    readOnly,
    surface,
    describedBy,
    onChange,
  }: BriefEditorProps,
) {
  const box = useRef<HTMLDivElement>(null);
  const emitted = useRef<{ value: string; keys: string } | null>(null);
  const known = useRef(new Map<string, PromptChip>());
  const [hosts, setHosts] = useState<readonly HTMLElement[]>([]);
  const [card, setCard] = useState<OpenCard | null>(null);

  for (const chip of chips) known.current.set(chip.key, chip);

  const refresh = useCallback(() => {
    const el = box.current;
    if (el === null) return;
    if (el.lastChild === null || !isEnd(el.lastChild)) el.append(endMarker());
    const read = serialize(el);
    setHosts(chipsOf(el));
    return read;
  }, []);

  const emit = useCallback(() => {
    const read = refresh();
    if (read === undefined) return;
    emitted.current = { value: read.value, keys: read.keys.join("\n") };
    onChange?.(
      read.value,
      read.keys.flatMap((key) => {
        const chip = known.current.get(key);
        return chip === undefined ? [] : [chip];
      }),
    );
  }, [refresh, onChange]);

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

  const insertText = (text: string) => {
    const selection = globalThis.getSelection();
    const el = box.current;
    if (!selection?.rangeCount || el === null) return;
    const range = selection.getRangeAt(0);
    deleteTextIn(el, range);
    const node = globalThis.document.createTextNode(text);
    range.insertNode(node);
    caretAfter(node);
    emit();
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

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("[data-chip-key]") !== null
    ) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.metaKey && !event.ctrlKey) insertText("\n");
      return;
    }
    if (event.key !== "Backspace" && event.key !== "Delete") return;
    if (box.current === null) return;
    if (isChip(neighbour(box.current, event.key === "Delete"))) {
      event.preventDefault();
    }
  };

  const guardActions = useRef({ insertText, emit });
  useEffect(() => {
    guardActions.current = { insertText, emit };
  });
  useEffect(() => {
    const el = box.current;
    if (el === null || readOnly) return;
    const guard = (event: InputEvent) => {
      const selection = globalThis.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      const type = event.inputType;
      if (range.collapsed) {
        if (!type.startsWith("delete")) return;
        if (isChip(neighbour(el, type.endsWith("Forward")))) {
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
  }, [readOnly]);

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    if (text !== "") insertText(text);
  };

  return (
    <>
      <div
        aria-describedby={describedBy}
        aria-label={label}
        aria-multiline="true"
        aria-readonly={readOnly ? true : undefined}
        contentEditable={!readOnly}
        data-slot="brief-editor"
        data-surface={surface}
        id={id}
        onDrop={(event) => event.preventDefault()}
        onInput={emit}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        ref={box}
        role="textbox"
        spellCheck
        suppressContentEditableWarning
        tabIndex={0}
        className={cn(
          "font-sans text-sm leading-6 whitespace-pre-wrap text-foreground outline-none [overflow-wrap:anywhere]",
          SURFACE[surface],
        )}
      />
      {hosts.map((host) => {
        const chip = known.current.get(host.dataset.chipKey ?? "");
        return chip === undefined ? null : createPortal(
          <ChipBody
            chip={chip}
            expanded={cardOpen && card?.host === host}
            host={host}
            onOpen={openCard}
          />,
          host,
          chip.key,
        );
      })}
      {cardOpen && card !== null && cardChip !== undefined
        ? (
          <ChipCard
            anchor={card.anchor}
            chip={cardChip}
            labels={labels}
            onClose={closeCard}
            onEscape={dismissCard}
          />
        )
        : null}
    </>
  );
}
