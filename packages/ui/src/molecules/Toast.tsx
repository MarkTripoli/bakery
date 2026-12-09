import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { IconGlyph, type IconGlyphName } from "../atoms/IconGlyph.tsx";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../feedback.css";

export type ToastProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    action?: ReactNode;
    children: ReactNode;
    onDismiss?: () => void;
    state?: "entering" | "visible" | "dismissed";
    tone?: "success" | "information" | "warning" | "error";
  };

const TONE_GLYPH: Record<NonNullable<ToastProps["tone"]>, IconGlyphName> = {
  success: "check",
  information: "info",
  warning: "caution",
  error: "alert",
};

const SHORT_DISPLAY_MS = 6000;
const ACTION_DISPLAY_MS = 10000;

const ToastRegionContext = createContext<HTMLElement | null | undefined>(
  undefined,
);

/** Holds the one stack where every toast in the app shell appears. */
export function ToastRegion({ children }: { children: ReactNode }) {
  const [region, setRegion] = useState<HTMLElement | null>(null);
  return (
    <ToastRegionContext.Provider value={region}>
      {children}
      <div
        className="ui-toast-region"
        data-ui-component="toastRegion"
        ref={setRegion}
      />
    </ToastRegionContext.Provider>
  );
}

function displayMs(
  tone: NonNullable<ToastProps["tone"]>,
  hasAction: boolean,
): number | null {
  if (hasAction) return ACTION_DISPLAY_MS;
  return tone === "success" || tone === "information" ? SHORT_DISPLAY_MS : null;
}

/** Announces a concise result of a recent action. */
export function Toast(
  {
    action,
    children,
    onDismiss,
    state = "visible",
    tone = "information",
    ...props
  }: ToastProps,
) {
  const region = useContext(ToastRegionContext);
  const [held, setHeld] = useState(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const lifetime = displayMs(tone, action !== undefined && action !== null);
  const counting = state !== "dismissed" && !held && lifetime !== null &&
    onDismiss !== undefined;
  useEffect(() => {
    if (!counting) return;
    const timer = globalThis.setTimeout(() => dismiss.current?.(), lifetime);
    return () => globalThis.clearTimeout(timer);
  }, [counting, lifetime]);
  if (state === "dismissed") {
    return (
      <div
        aria-hidden="true"
        className={["ui-toast", `ui-toast--${tone}`].join(" ")}
        {...props}
        data-state={state}
        data-ui-component="toast"
        data-variant={tone}
        hidden
      />
    );
  }
  const message = (
    <div
      aria-busy={state === "entering" || undefined}
      className={["ui-toast", `ui-toast--${tone}`].join(" ")}
      onBlur={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      role={tone === "error" ? "alert" : "status"}
      {...props}
      data-state={state}
      data-ui-component="toast"
      data-variant={tone}
    >
      <span className="ui-toast__icon">
        <IconGlyph name={TONE_GLYPH[tone]} size="large" />
      </span>
      <div className="ui-toast__content">{children}</div>
      {action ? <div className="ui-toast__action">{action}</div> : null}
      {onDismiss
        ? (
          <button
            aria-label="Dismiss notification"
            className="ui-feedback-dismiss"
            onClick={onDismiss}
            type="button"
          >
            ×
          </button>
        )
        : null}
    </div>
  );
  if (region === undefined) return message;
  return region === null ? null : createPortal(message, region);
}
