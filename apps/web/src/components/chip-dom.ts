import type { PromptChip } from "@/components/new-task/composer-types";

export const MARKER = /\[ref:(\d+)\]/g;
export const LITERAL_MARKER = "[ref\u200b:";
export const SCREEN_EDGE = 16;
export const PHONE_WIDTH = 640;
export const POPOVER_GAP = 6;
export const CHIP_HOST = "inline-block max-w-full align-baseline select-all";

export function chipHost(key: string, hostClass: string): HTMLElement {
  const host = globalThis.document.createElement("span");
  host.contentEditable = "false";
  host.dataset.chipKey = key;
  host.className = hostClass;
  return host;
}

export function endMarker(): HTMLElement {
  const end = globalThis.document.createElement("br");
  end.dataset.promptEnd = "true";
  return end;
}

export function isEnd(node: Node): boolean {
  return node instanceof HTMLElement && node.dataset.promptEnd !== undefined;
}

export function chipKeyOf(node: Node): string | undefined {
  return node instanceof HTMLElement ? node.dataset.chipKey : undefined;
}

export function serialize(box: HTMLElement): { value: string; keys: string[] } {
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

export function seed(
  box: HTMLElement,
  value: string,
  chips: readonly PromptChip[],
  hostClass: string,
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
    box.append(chipHost(chip.key, hostClass));
    from = found.index + found[0].length;
  }
  if (from < value.length) {
    box.append(globalThis.document.createTextNode(value.slice(from)));
  }
  box.append(endMarker());
}

export function chipsOf(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>("[data-chip-key]"));
}

export function caretAfter(node: Node): void {
  const selection = globalThis.getSelection();
  const range = globalThis.document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function neighbour(box: HTMLElement, forward: boolean): Node | null {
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

export function rangeHasChip(box: HTMLElement, range: Range): boolean {
  return chipsOf(box).some((host) => range.intersectsNode(host));
}

export function deleteTextIn(box: HTMLElement, range: Range): void {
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

export function placePopover(
  popover: HTMLElement,
  anchor: DOMRect,
  column?: DOMRect,
): void {
  const screenWidth = globalThis.document.documentElement.clientWidth;
  const phone = screenWidth < PHONE_WIDTH;
  const minLeft = phone || column === undefined
    ? SCREEN_EDGE
    : Math.max(SCREEN_EDGE, column.left);
  const maxRight = phone || column === undefined
    ? screenWidth - SCREEN_EDGE
    : Math.min(screenWidth - SCREEN_EDGE, column.right);
  popover.style.width = "";
  const natural = phone ? screenWidth : popover.offsetWidth;
  const width = Math.min(natural, maxRight - minLeft);
  let left = phone ? SCREEN_EDGE : anchor.left;
  if (left + width > maxRight) left = Math.min(anchor.right, maxRight) - width;
  left = Math.max(minLeft, left);
  const room = globalThis.innerHeight - anchor.bottom - POPOVER_GAP;
  const top = popover.offsetHeight > room && anchor.top > room
    ? anchor.top - POPOVER_GAP - popover.offsetHeight
    : anchor.bottom + POPOVER_GAP;
  popover.style.left = Math.round(left) + "px";
  popover.style.top = Math.round(top) + "px";
  popover.style.width = phone || width < natural ? width + "px" : "";
}
