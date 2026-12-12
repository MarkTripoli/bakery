import {
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
} from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { Skeleton } from "../atoms/Skeleton.tsx";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "./option-cards.css";

export type OptionCard = {
  readonly value: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly icon?: ReactNode;
  readonly meta?: ReactNode;
};

export type OptionCardsProps =
  & SemanticNativeProps<
    Omit<
      HTMLAttributes<HTMLDivElement>,
      "children" | "onChange" | "role" | "aria-label" | "aria-labelledby"
    >
  >
  & {
    label: ReactNode;
    options: readonly OptionCard[];
    value: string | null;
    onValueChange: (value: string) => void;
    onConfirm?: () => void;
    disabled?: boolean;
    loadingCount?: number;
  };

function columnsOf(grid: HTMLElement): number {
  return Math.max(
    1,
    getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean)
      .length,
  );
}

export function OptionCards(
  {
    disabled = false,
    label,
    loadingCount = 0,
    onConfirm,
    onValueChange,
    options,
    value,
    ...props
  }: OptionCardsProps,
) {
  const id = useId();
  const grid = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex((option) => option.value === value);
  const stop = selected === -1 ? 0 : selected;

  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined) return;
    onValueChange(option.value);
    cards.current[index]?.focus();
  };

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const count = options.length;
    if (event.key === "Enter") {
      event.preventDefault();
      onConfirm?.();
      return;
    }
    const rtl = grid.current !== null &&
      getComputedStyle(grid.current).direction === "rtl";
    const columns = grid.current === null ? 1 : columnsOf(grid.current);
    const step = (delta: number) => {
      event.preventDefault();
      choose((index + delta + count) % count);
    };
    const row = (delta: number) => {
      event.preventDefault();
      const next = index + delta;
      if (next >= 0 && next < count) choose(next);
    };
    switch (event.key) {
      case "ArrowRight":
        return step(rtl ? -1 : 1);
      case "ArrowLeft":
        return step(rtl ? 1 : -1);
      case "ArrowDown":
        return row(columns);
      case "ArrowUp":
        return row(-columns);
      case "Home":
        event.preventDefault();
        return choose(0);
      case "End":
        event.preventDefault();
        return choose(count - 1);
    }
  };

  return (
    <div
      className="ui-option-cards"
      {...props}
      data-state={disabled
        ? "disabled"
        : loadingCount > 0
        ? "loading"
        : "default"}
      data-ui-component="optionCards"
      data-variant="grid"
    >
      <span className="ui-option-cards__label" id={`${id}-label`}>
        {label}
      </span>
      <div
        aria-busy={loadingCount > 0 || undefined}
        aria-labelledby={`${id}-label`}
        className="ui-option-cards__grid"
        ref={grid}
        role="radiogroup"
      >
        {options.map((option, index) => {
          const checked = index === selected;
          const key = `${id}-${index}`;
          return (
            <button
              aria-checked={checked}
              aria-describedby={[
                option.description ? `${key}-description` : null,
                option.meta ? `${key}-meta` : null,
              ].filter(Boolean).join(" ") || undefined}
              aria-labelledby={`${key}-title`}
              className="ui-option-cards__card"
              data-checked={checked ? "true" : "false"}
              disabled={disabled}
              key={option.value}
              onClick={() => choose(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              ref={(element) => {
                cards.current[index] = element;
              }}
              role="radio"
              tabIndex={index === stop ? 0 : -1}
              type="button"
            >
              <span className="ui-option-cards__head">
                {option.icon
                  ? (
                    <span aria-hidden="true" className="ui-option-cards__icon">
                      {option.icon}
                    </span>
                  )
                  : null}
                {checked
                  ? (
                    <span aria-hidden="true" className="ui-option-cards__check">
                      <IconGlyph name="check" />
                    </span>
                  )
                  : null}
              </span>
              <span className="ui-option-cards__text">
                <span className="ui-option-cards__title" id={`${key}-title`}>
                  {option.title}
                </span>
                {option.description
                  ? (
                    <span
                      className="ui-option-cards__description"
                      id={`${key}-description`}
                    >
                      {option.description}
                    </span>
                  )
                  : null}
              </span>
              {option.meta
                ? (
                  <span
                    className="ui-option-cards__meta"
                    id={`${key}-meta`}
                  >
                    {option.meta}
                  </span>
                )
                : null}
            </button>
          );
        })}
        {Array.from({ length: loadingCount }, (_, index) => (
          <div
            aria-hidden="true"
            className="ui-option-cards__card ui-option-cards__card--loading"
            key={`loading-${index}`}
          >
            <span className="ui-option-cards__head">
              <span className="ui-option-cards__icon">
                <Skeleton shape="surface" />
              </span>
            </span>
            <span className="ui-option-cards__text">
              <Skeleton shape="text" />
              <Skeleton shape="text" />
              <Skeleton shape="text" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
