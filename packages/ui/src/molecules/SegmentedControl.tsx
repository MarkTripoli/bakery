import { type ChangeEvent, type ReactNode, useRef } from "react";
import { useEdgeFade } from "../use-edge-fade.ts";
import "../controls.css";

export type SegmentedControlOption = {
  count?: number | string;
  disabled?: boolean;
  dot?: boolean;
  icon?: ReactNode;
  label: string;
  value: string;
};
export type SegmentedControlProps = {
  "aria-label": string;
  name: string;
  onChange: (value: string) => void;
  options: readonly SegmentedControlOption[];
  state?: "default" | "selected" | "focus" | "disabled";
  variant?: "single" | "inline" | "wrap";
  value: string;
};

export function SegmentedControl(
  {
    "aria-label": ariaLabel,
    name,
    onChange,
    options,
    state,
    value,
    variant = "single",
  }: SegmentedControlProps,
) {
  const track = useRef<HTMLFieldSetElement>(null);
  const fade = useEdgeFade(track, options);
  return (
    <fieldset
      aria-label={ariaLabel}
      className={`ui-segmented-control ui-segmented-control--${variant}`}
      data-fade-left={fade.left}
      data-fade-right={fade.right}
      data-ui-component="segmentedControl"
      data-state={state ?? "selected"}
      data-variant={variant}
      ref={track}
    >
      {options.map((option) => (
        <label key={option.value}>
          <input
            checked={option.value === value}
            className="ui-segmented-control__input"
            disabled={option.disabled}
            name={name}
            onChange={(event: ChangeEvent<HTMLInputElement>) =>
              onChange(event.target.value)}
            type="radio"
            value={option.value}
          />
          <span className="ui-segmented-control__item">
            {option.icon}
            {option.dot
              ? (
                <span
                  aria-hidden="true"
                  className="ui-segmented-control__dot"
                />
              )
              : null}
            {option.label}
            {option.count === undefined ? null : (
              <>
                {" "}
                <span className="ui-segmented-control__count">
                  {option.count}
                </span>
              </>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
