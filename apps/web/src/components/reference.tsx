import type { HTMLAttributes } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type ReferenceKind, shortReference } from "../app/reference-short.ts";

export type ReferenceLabels = {
  readonly kind: string;
  readonly copy: string;
  readonly copied: string;
  readonly copyFailed: string;
  readonly close: string;
  readonly opensNewTab: string;
  readonly destination?: string;
};

export type ReferenceProps =
  & Omit<HTMLAttributes<HTMLSpanElement>, "children" | "className" | "style">
  & {
    readonly kind: ReferenceKind;
    readonly value: string;
    readonly label?: string;
    readonly href?: string;
    readonly external?: boolean;
    readonly labels: ReferenceLabels;
    readonly trailing?: string;
    readonly defaultOpen?: boolean;
    readonly defaultCopy?: "copied" | "failed";
  };

const HOVER_OPEN_MS = 300;
const EDGE_GAP = 8;
const COPIED_MS = 2500;
const COARSE_TARGET =
  "pointer-coarse:-mx-3 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:px-3";

function clipBounds(card: HTMLElement) {
  const root = globalThis.document.documentElement;
  let left = 0;
  let right = root.clientWidth;
  let top = 0;
  let bottom = root.clientHeight;
  for (
    let node = card.parentElement;
    node !== null;
    node = node.parentElement
  ) {
    const style = globalThis.getComputedStyle(node);
    const sideways = style.overflowX !== "visible";
    const upright = style.overflowY !== "visible";
    if (!sideways && !upright) continue;
    const box = node.getBoundingClientRect();
    if (sideways) {
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
    }
    if (upright) {
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
  }
  return { bottom, left, right, top };
}

const SHEET_GAP = 16;

function pinSheetToWindow(card: HTMLElement) {
  card.style.left = "";
  card.style.right = "";
  card.style.bottom = "";
  const style = globalThis.getComputedStyle(card);
  const box = card.getBoundingClientRect();
  const width = globalThis.document.documentElement.clientWidth;
  const left = parseFloat(style.left) + SHEET_GAP - box.left;
  const right = parseFloat(style.right) + box.right - (width - SHEET_GAP);
  const bottom = parseFloat(style.bottom) + box.bottom -
    (globalThis.innerHeight - SHEET_GAP);
  card.style.left = `${left}px`;
  card.style.right = `${right}px`;
  card.style.bottom = `${bottom}px`;
}

function placeCard(card: HTMLElement) {
  card.style.insetInlineStart = "";
  card.style.maxInlineSize = "";
  card.style.insetBlockStart = "";
  card.style.insetBlockEnd = "";
  if (globalThis.getComputedStyle(card).position === "fixed") {
    pinSheetToWindow(card);
    return;
  }
  const { bottom, left, right, top } = clipBounds(card);
  const room = right - left - 2 * EDGE_GAP;
  let box = card.getBoundingClientRect();
  if (box.width > room) {
    card.style.maxInlineSize = `${Math.max(room, 0)}px`;
    box = card.getBoundingClientRect();
  }
  let shift = 0;
  if (box.right > right - EDGE_GAP) shift = right - EDGE_GAP - box.right;
  if (box.left + shift < left + EDGE_GAP) shift = left + EDGE_GAP - box.left;
  if (shift !== 0) {
    const rtl = globalThis.getComputedStyle(card).direction === "rtl";
    card.style.insetInlineStart = `${rtl ? -shift : shift}px`;
  }
  if (box.bottom > bottom - EDGE_GAP) {
    card.style.insetBlockStart = "auto";
    card.style.insetBlockEnd = "calc(100% + 0.5rem)";
    if (card.getBoundingClientRect().top < top + EDGE_GAP) {
      card.style.insetBlockStart = "";
      card.style.insetBlockEnd = "";
      card.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}

function Identifier(
  { code, fit, value }: {
    readonly code?: boolean;
    readonly fit?: boolean;
    readonly value: string;
  },
) {
  return (
    <span
      className={cn(
        code ? "font-mono text-[0.9em]" : "font-mono tabular-nums",
        fit ? "whitespace-nowrap" : "[overflow-wrap:anywhere]",
      )}
      data-slot="identifier"
    >
      {value}
    </span>
  );
}

export function Reference(
  {
    kind,
    value,
    label,
    href,
    external = false,
    labels,
    trailing,
    defaultOpen = false,
    defaultCopy,
    ...props
  }: ReferenceProps,
) {
  const shown = label ?? shortReference(kind, value);
  const hasCard = shown !== value;
  const linked = href !== undefined;
  const cardId = useId();
  const root = useRef<HTMLSpanElement>(null);
  const cardEl = useRef<HTMLSpanElement>(null);
  const handingBack = useRef(false);
  const [open, setOpen] = useState(defaultOpen);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">(
    defaultCopy ?? "idle",
  );
  const timers = useRef<{
    hover?: ReturnType<typeof globalThis.setTimeout>;
    copied?: ReturnType<typeof globalThis.setTimeout>;
  }>({});

  useEffect(() => {
    const held = timers.current;
    return () => {
      globalThis.clearTimeout(held.hover);
      globalThis.clearTimeout(held.copied);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (cardEl.current !== null) placeCard(cardEl.current);
    };
    place();
    globalThis.addEventListener("resize", place);
    globalThis.addEventListener("scroll", place, true);
    return () => {
      globalThis.removeEventListener("resize", place);
      globalThis.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node | null)) setOpen(false);
    };
    globalThis.document.addEventListener("pointerdown", away);
    return () => globalThis.document.removeEventListener("pointerdown", away);
  }, [open]);

  useEffect(() => {
    if (!open) setCopy("idle");
  }, [open]);

  const copyValue = async () => {
    globalThis.clearTimeout(timers.current.copied);
    try {
      await globalThis.navigator.clipboard.writeText(value);
      setCopy("copied");
      timers.current.copied = globalThis.setTimeout(
        () => setCopy("idle"),
        COPIED_MS,
      );
    } catch {
      setCopy("failed");
    }
  };

  const state = open
    ? copy === "copied"
      ? "copied"
      : copy === "failed"
      ? "copy-failed"
      : "card-open"
    : linked
    ? external ? "external" : "linked"
    : "plain";
  const text = linked
    ? (
      <a
        className={cn(
          "rounded-sm font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          COARSE_TARGET,
        )}
        href={href}
        rel={external ? "noreferrer" : undefined}
        target={external ? "_blank" : undefined}
      >
        <span className="whitespace-nowrap">
          <Identifier
            code={kind === "machine" || kind === "person"}
            fit
            value={shown}
          />
          {external
            ? (
              <ArrowUpRightIcon
                aria-hidden="true"
                className="ms-1 inline size-3 align-[-0.125em] rtl:-scale-x-100"
              />
            )
            : null}
        </span>
        {external
          ? <span className="sr-only">{` ${labels.opensNewTab}`}</span>
          : null}
      </a>
    )
    : (
      <span
        aria-controls={hasCard && open ? cardId : undefined}
        aria-expanded={hasCard ? open : undefined}
        className={cn(
          "ui-reference__plain underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          COARSE_TARGET,
        )}
        onClick={hasCard ? () => setOpen((now) => !now) : undefined}
        onKeyDown={hasCard
          ? (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpen((now) => !now);
            }
          }
          : undefined}
        role={hasCard ? "button" : undefined}
        tabIndex={hasCard ? 0 : undefined}
      >
        <Identifier fit value={shown} />
      </span>
    );

  return (
    <span
      {...props}
      className="relative inline"
      data-kind={kind}
      data-linked={linked ? "true" : "false"}
      data-open={open ? "true" : "false"}
      data-state={state}
      data-ui-component="reference"
      data-variant="default"
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
      onFocus={(event) => {
        if (handingBack.current) {
          handingBack.current = false;
          return;
        }
        if (
          hasCard && (event.target as HTMLElement).matches(":focus-visible")
        ) setOpen(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          const inside = cardEl.current?.contains(
            globalThis.document.activeElement,
          ) ?? false;
          setOpen(false);
          if (inside) {
            const target = root.current?.querySelector<HTMLElement>(
              "a, .ui-reference__plain",
            );
            if (target) {
              handingBack.current = true;
              target.focus();
              handingBack.current = false;
            }
          }
        }
      }}
      onPointerEnter={(event) => {
        if (!hasCard || event.pointerType !== "mouse") return;
        globalThis.clearTimeout(timers.current.hover);
        timers.current.hover = globalThis.setTimeout(
          () => setOpen(true),
          HOVER_OPEN_MS,
        );
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        globalThis.clearTimeout(timers.current.hover);
        if (!root.current?.contains(globalThis.document.activeElement)) {
          setOpen(false);
        }
      }}
      ref={root}
    >
      {trailing === undefined || trailing === ""
        ? text
        : (
          <span className="whitespace-nowrap" data-trailing={trailing}>
            {text}
            {trailing}
          </span>
        )}
      {hasCard && open
        ? (
          <span
            aria-label={labels.kind}
            className="fixed inset-x-4 bottom-4 z-50 grid justify-items-start gap-2 rounded-lg border bg-popover p-3 text-start whitespace-normal text-popover-foreground shadow-md min-[744px]:absolute min-[744px]:inset-x-auto min-[744px]:start-0 min-[744px]:top-[calc(100%+0.5rem)] min-[744px]:bottom-auto min-[744px]:w-max min-[744px]:max-w-80"
            id={cardId}
            ref={cardEl}
            role="group"
          >
            <span className="text-sm text-muted-foreground">{labels.kind}</span>
            <Identifier value={value} />
            {external && labels.destination !== undefined
              ? (
                <span className="text-sm text-muted-foreground">
                  {labels.destination}
                </span>
              )
              : null}
            <span className="flex w-full flex-wrap gap-2 min-[744px]:inline-flex min-[744px]:w-auto">
              <Button
                className="flex-1 pointer-coarse:h-11 min-[744px]:flex-none"
                onClick={copyValue}
                variant="outline"
              >
                {copy === "copied" ? labels.copied : labels.copy}
              </Button>
              <Button
                className="flex-1 pointer-coarse:h-11 min-[744px]:hidden"
                onClick={() => setOpen(false)}
                variant="outline"
              >
                {labels.close}
              </Button>
            </span>
            {copy === "failed"
              ? (
                <span className="text-sm text-muted-foreground">
                  {labels.copyFailed}
                </span>
              )
              : null}
            <span className="sr-only" role="status">
              {copy === "copied"
                ? labels.copied
                : copy === "failed"
                ? labels.copyFailed
                : ""}
            </span>
          </span>
        )
        : null}
    </span>
  );
}
