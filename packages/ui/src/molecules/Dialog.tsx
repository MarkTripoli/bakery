import type { DialogHTMLAttributes, ReactNode } from "react";
import { useId, useRef, useState } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { containDialogFocus, useNativeDialogOpen } from "./dialog-focus.ts";
import "../feedback.css";

export type DialogProps =
  & Omit<
    SemanticNativeProps<DialogHTMLAttributes<HTMLDialogElement>>,
    "open" | "title"
  >
  & {
    children: ReactNode;
    defaultOpen?: boolean;
    dismissDisabled?: boolean;
    dismissLabel?: string;
    footer?: ReactNode;
    footerNote?: ReactNode;
    fullOnPhone?: boolean;
    headerActions?: ReactNode;
    meta?: ReactNode;
    onOpenChange?: (open: boolean) => void;
    open?: boolean;
    state?: "closed" | "open" | "submitting" | "error";
    title: ReactNode;
    variant?: "form" | "information" | "viewer";
  };

/** Native modal dialog with browser-managed focus containment. */
export function Dialog(
  {
    children,
    defaultOpen = false,
    dismissDisabled = false,
    dismissLabel = "Close dialog",
    footer,
    footerNote,
    fullOnPhone = false,
    headerActions,
    meta,
    onClose,
    onCancel,
    onOpenChange,
    onKeyDown,
    open,
    state,
    title,
    "aria-labelledby": ariaLabelledby,
    variant = "information",
    ...props
  }: DialogProps,
) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = open ?? uncontrolledOpen;
  const resolvedState = isOpen
    ? state === "closed" ? "open" : state ?? "open"
    : "closed";
  const setOpen = (nextOpen: boolean) => {
    if (open === undefined) setUncontrolledOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };

  const reopenIfStillOpen = useNativeDialogOpen(dialogRef, isOpen);
  const heading = <h2 className="ui-dialog__title" id={titleId}>{title}</h2>;

  return (
    <dialog
      {...props}
      aria-busy={resolvedState === "submitting" || undefined}
      aria-modal="true"
      aria-labelledby={ariaLabelledby ?? titleId}
      className={["ui-dialog", `ui-dialog--${variant}`].filter(Boolean).join(
        " ",
      )}
      data-ui-component="dialog"
      data-full-on-phone={fullOnPhone || undefined}
      data-state={resolvedState}
      data-variant={variant}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (!event.defaultPrevented) containDialogFocus(event);
      }}
      onCancel={(event) => {
        onCancel?.(event);
        if (!event.defaultPrevented) {
          event.preventDefault();
          if (!dismissDisabled) setOpen(false);
        }
      }}
      onClose={(event) => {
        onClose?.(event);
        if (!isOpen) return;
        if (!dismissDisabled) setOpen(false);
        reopenIfStillOpen();
      }}
      ref={dialogRef}
    >
      <div className="ui-dialog__header">
        {meta
          ? (
            <div className="ui-dialog__heading">
              {heading}
              <p className="ui-dialog__meta">{meta}</p>
            </div>
          )
          : heading}
        {headerActions}
        <button
          aria-label={dismissLabel}
          className="ui-feedback-dismiss"
          disabled={dismissDisabled}
          onClick={() => setOpen(false)}
          type="button"
        >
          ×
        </button>
      </div>
      <div className="ui-dialog__content">{children}</div>
      {footer || footerNote
        ? (
          <div className="ui-dialog__footer">
            {footerNote
              ? <p className="ui-dialog__footer-note">{footerNote}</p>
              : null}
            {footer}
          </div>
        )
        : null}
    </dialog>
  );
}
