import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "../atoms/IconButton.tsx";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import {
  type SemanticNativeProps,
  withoutSemanticOwnerProps,
} from "../foundations/semantic-native-props.ts";
import "../feedback.css";

export type HelpTipProps =
  & SemanticNativeProps<
    Omit<
      ButtonHTMLAttributes<HTMLButtonElement>,
      | "aria-describedby"
      | "aria-label"
      | "children"
      | "onBlur"
      | "onClick"
      | "onFocus"
      | "onKeyDown"
      | "onPointerEnter"
      | "onPointerLeave"
      | "title"
      | "type"
    >
  >
  & {
    /** The help text. It describes the button; it is never the only way to do the task. */
    children: string;
    /** The accessible name of the close button shown on a phone. */
    closeLabel?: string;
    /** The button's accessible name, such as "About enforcement". */
    label: string;
    placement?: "auto" | "above";
  };

/** Fired on the window when a HelpTip opens, so the others close. */
const OPENED = "bakery:help-tip-opened";
const BESIDE_GAP = 8;
const EDGE = 16;

export function HelpTip(
  {
    children,
    closeLabel = "Close help",
    label,
    placement = "auto",
    ...unsafeProps
  }: HelpTipProps,
) {
  const props = withoutSemanticOwnerProps(unsafeProps);
  const id = useId();
  const textId = `${id}-text`;
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = !dismissed && (hovered || focused || tapped);
  const [place, setPlace] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = rootRef.current?.querySelector("button");
      const panel = panelRef.current;
      if (
        !button || !panel || globalThis.matchMedia("(max-width: 743px)").matches
      ) {
        setPlace(undefined);
        return;
      }
      const box = button.getBoundingClientRect();
      const rtl = getComputedStyle(button).direction === "rtl";
      const width = document.documentElement.clientWidth;
      const height = globalThis.innerHeight;
      const size = panel.getBoundingClientRect();
      const top = Math.max(
        EDGE,
        Math.min(box.top, height - size.height - EDGE),
      );
      const room = Math.min(320, width - 2 * EDGE);
      const start = Math.max(
        EDGE,
        Math.min(rtl ? width - box.right : box.left, width - room - EDGE),
      );
      const others = [
        ...document.querySelectorAll(".ui-help-tip > button"),
      ].filter((other) => other !== button).map((other) =>
        other.getBoundingClientRect()
      );
      const covers = (x: number, y: number) =>
        others.some((other) =>
          x < other.right && other.left < x + size.width &&
          y < other.bottom && other.top < y + size.height
        );
      type Candidate = {
        readonly style: CSSProperties;
        readonly x: number;
        readonly y: number;
      };
      const beside = (x: number): Candidate => ({
        style: { left: x, insetBlockStart: top, marginBlock: 0 },
        x,
        y: top,
      });
      const after = box.right + BESIDE_GAP;
      const before = box.left - BESIDE_GAP - size.width;
      const fitsAfter = after + size.width <= width - EDGE;
      const fitsBefore = before >= EDGE;
      const preferred = rtl
        ? (fitsBefore ? [beside(before)] : [])
        : (fitsAfter ? [beside(after)] : []);
      const last = rtl
        ? (fitsAfter ? [beside(after)] : [])
        : (fitsBefore ? [beside(before)] : []);
      const belowBox: Candidate = {
        style: { insetInlineStart: start, insetBlockStart: box.bottom },
        x: start,
        y: box.bottom + BESIDE_GAP,
      };
      const aboveBox: Candidate = {
        style: { insetInlineStart: start, insetBlockEnd: height - box.top },
        x: start,
        y: box.top - BESIDE_GAP - size.height,
      };
      const verticals = placement === "auto" && box.top < height / 2
        ? [belowBox, aboveBox]
        : [aboveBox];
      const candidates = placement === "above"
        ? verticals
        : [...preferred, ...verticals, ...last];
      setPlace(
        (candidates.find((candidate) => !covers(candidate.x, candidate.y)) ??
          candidates[0]).style,
      );
    };
    place();
    globalThis.addEventListener("resize", place);
    globalThis.addEventListener("scroll", place, true);
    return () => {
      globalThis.removeEventListener("resize", place);
      globalThis.removeEventListener("scroll", place, true);
    };
  }, [open, placement]);

  // Never two at once: opening one closes any other that is open.
  useEffect(() => {
    if (!open) return;
    globalThis.dispatchEvent(new CustomEvent(OPENED, { detail: id }));
  }, [open, id]);
  useEffect(() => {
    const closeForAnother = (event: Event) => {
      if ((event as CustomEvent<string>).detail === id) return;
      setHovered(false);
      setTapped(false);
      setDismissed(true);
    };
    globalThis.addEventListener(OPENED, closeForAnother);
    return () => globalThis.removeEventListener(OPENED, closeForAnother);
  }, [id]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setHovered(false);
        setTapped(false);
        setDismissed(true);
      }
    };
    const scrolled = (event: Event) => {
      // Scrolling the panel's own long text is reading it, not leaving it.
      if (rootRef.current?.contains(event.target as Node)) return;
      if (globalThis.matchMedia("(max-width: 743px)").matches) {
        setDismissed(true);
      }
    };
    document.addEventListener("pointerdown", outside);
    globalThis.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      globalThis.removeEventListener("scroll", scrolled, true);
    };
  }, [open]);

  const restoringFocus = useRef(false);
  const close = () => {
    setDismissed(true);
    setTapped(false);
    // Focus stays on the help button, and returning it there does not reopen the text.
    restoringFocus.current = true;
    rootRef.current?.querySelector("button")?.focus();
    restoringFocus.current = false;
  };

  return (
    <span
      className="ui-help-tip"
      data-state={open ? (focused ? "focus" : "open") : "closed"}
      data-ui-component="helpTip"
      data-variant="default"
      onBlur={(event: FocusEvent<HTMLSpanElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
          setTapped(false);
        }
      }}
      onFocus={() => {
        setFocused(true);
        if (!restoringFocus.current) setDismissed(false);
      }}
      onPointerEnter={(event: PointerEvent<HTMLSpanElement>) => {
        if (event.pointerType === "touch") return;
        setDismissed(false);
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      ref={rootRef}
    >
      <IconButton
        {...props}
        aria-describedby={textId}
        label={label}
        onClick={() => {
          setDismissed(false);
          setTapped((current) => !current);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setDismissed(true);
          }
        }}
        variant="compact"
      >
        <IconGlyph name="info" size="small" />
      </IconButton>
      <span
        className="ui-help-tip__panel"
        onPointerDown={() => {
          if (!globalThis.matchMedia("(max-width: 743px)").matches) {
            setHovered(false);
            setTapped(false);
            setDismissed(true);
          }
        }}
        ref={panelRef}
        style={place}
      >
        <span className="ui-help-tip__head">
          <span className="ui-help-tip__title">{label}</span>
          <IconButton label={closeLabel} onClick={close} variant="compact">
            <span aria-hidden="true">×</span>
          </IconButton>
        </span>
        <span className="ui-help-tip__text" id={textId} role="tooltip">
          {children}
        </span>
      </span>
    </span>
  );
}
