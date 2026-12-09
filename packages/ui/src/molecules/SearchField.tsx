import {
  type ChangeEvent,
  type InputHTMLAttributes,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import {
  type SemanticNativeProps,
  withoutSemanticOwnerProps,
} from "../foundations/semantic-native-props.ts";
import { useDescribedBy } from "../atoms/field-error.ts";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import "../controls.css";

export type SearchFieldProps =
  & Omit<
    SemanticNativeProps<InputHTMLAttributes<HTMLInputElement>>,
    "type"
  >
  & {
    clearLabel?: string;
    message?: ReactNode;
    state?: "empty" | "typing" | "loading" | "results" | "error";
    variant?: "local" | "server";
  };

function clearInput(input: HTMLInputElement) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setValue?.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

export function SearchField(
  {
    "aria-busy": ariaBusy,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    clearLabel = "Clear search",
    message,
    onChange,
    state,
    variant = "local",
    ...unsafeProps
  }: SearchFieldProps,
) {
  const props = withoutSemanticOwnerProps(unsafeProps);
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(
    String(props.value ?? props.defaultValue ?? "").length > 0,
  );
  const hasText = props.value === undefined
    ? typed
    : String(props.value).length > 0;
  const describedBy = useDescribedBy(
    [ariaDescribedBy, message ? messageId : undefined].filter(Boolean)
      .join(" ") || undefined,
  );
  return (
    <div
      className={`ui-search-field ui-search-field--${variant}`}
      data-state={state}
      data-ui-component="searchField"
      data-variant={variant}
    >
      <div className="ui-search-field__control">
        <span aria-hidden="true" className="ui-search-field__icon">
          <IconGlyph name="search" size="small" />
        </span>
        <input
          {...props}
          aria-busy={state === "loading" ? true : ariaBusy}
          aria-describedby={describedBy}
          aria-invalid={state === "error" ? true : ariaInvalid}
          className="ui-search-field__input"
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            setTyped(event.target.value.length > 0);
            onChange?.(event);
          }}
          ref={input}
          type="search"
        />
        {hasText && !props.disabled && !props.readOnly
          ? (
            <button
              aria-label={clearLabel}
              className="ui-search-field__clear"
              onClick={() => {
                if (input.current) clearInput(input.current);
              }}
              type="button"
            >
              <IconGlyph name="close" size="small" />
            </button>
          )
          : null}
      </div>
      <div
        aria-atomic="true"
        aria-live={state === "error" ? "assertive" : "polite"}
        className="ui-search-field__message"
        id={messageId}
        role={state === "error" ? "alert" : "status"}
      >
        {message}
      </div>
    </div>
  );
}
