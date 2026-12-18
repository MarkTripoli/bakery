import { cn } from "cn";
import type { HTMLAttributes, LiHTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/button";

export type OutlineRowProps =
  & Omit<LiHTMLAttributes<HTMLLIElement>, "title">
  & {
    title: ReactNode;
    summary?: ReactNode;
    icon?: ReactNode;
    selected?: boolean;
    controls?: string;
    needsSetup?: boolean;
    faded?: boolean;
    needsSetupLabel?: ReactNode;
    codeMark?: ReactNode;
    selectLabel?: string;
    onSelect?: () => void;
    caption?: boolean;
    children?: ReactNode;
    add?: ReactNode;
  };

export function OutlineRow(
  {
    add,
    caption = false,
    children,
    className,
    codeMark,
    controls,
    faded = false,
    icon,
    needsSetup = false,
    needsSetupLabel,
    onSelect,
    selectLabel,
    selected = false,
    summary,
    title,
    ...props
  }: OutlineRowProps,
) {
  const mainClass =
    "ui-outline__main flex min-h-11 min-w-0 flex-auto items-center gap-2 border-0 bg-transparent px-0 py-1 text-start text-foreground";
  const body = (
    <>
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="ui-outline__icon inline-flex size-8 flex-none items-center justify-center rounded-sm bg-muted text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <span className="ui-outline__body flex min-w-0 flex-col md:flex-row md:flex-wrap md:items-baseline md:gap-x-3">
        <span className="ui-outline__title text-base wrap-anywhere">
          {title}
        </span>
        {needsSetup
          ? (
            <span className="ui-outline__needs-setup text-sm text-destructive wrap-anywhere">
              {needsSetupLabel}
            </span>
          )
          : summary === undefined
          ? null
          : (
            <span className="ui-outline__summary text-sm text-muted-foreground wrap-anywhere">
              {summary}
            </span>
          )}
      </span>
    </>
  );
  return (
    <li
      {...props}
      className={cn(
        "ui-outline__item flex min-w-0 flex-col",
        needsSetup && "outline-2 outline-offset-1 outline-(--status-red)",
        faded && "opacity-60",
        className,
      )}
      data-caption={caption ? "true" : undefined}
      data-faded={faded ? "true" : undefined}
      data-needs-setup={needsSetup ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-state={needsSetup
        ? "needs-setup"
        : selected
        ? "selected"
        : "default"}
      data-ui-component="outlineRow"
      data-variant={caption ? "caption" : "row"}
    >
      {caption
        ? (
          <span className="ui-outline__caption py-1 text-sm text-muted-foreground">
            {title}
          </span>
        )
        : (
          <div
            className={cn(
              "ui-outline__row box-border flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-transparent px-2 has-[>button:hover]:bg-muted",
              selected &&
                "border-foreground bg-muted shadow-[inset_0_0_0_1px_var(--color-foreground)]",
              needsSetup && "border-destructive",
            )}
          >
            {onSelect === undefined
              ? <span className={mainClass}>{body}</span>
              : (
                <Button
                  aria-controls={selected ? controls : undefined}
                  aria-expanded={controls === undefined ? undefined : selected}
                  aria-label={selectLabel}
                  className={cn(
                    mainClass,
                    "h-auto justify-start whitespace-normal font-normal hover:bg-transparent cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  )}
                  onClick={onSelect}
                  type="button"
                  variant="ghost"
                >
                  {body}
                </Button>
              )}
            {codeMark === undefined
              ? null
              : (
                <span className="ui-outline__code inline-flex flex-none items-center text-muted-foreground">
                  {codeMark}
                </span>
              )}
          </div>
        )}
      {children}
      {add === undefined
        ? null
        : (
          <div className="ui-outline__add box-border flex w-[calc(2.5rem+1px)] items-center justify-center ps-[calc(0.5rem+1px)]">
            {add}
          </div>
        )}
    </li>
  );
}

export type OutlineListProps = HTMLAttributes<HTMLUListElement>;

export function OutlineList(
  { children, className, ...props }: OutlineListProps,
) {
  return (
    <ul
      {...props}
      className={cn(
        "ui-outline m-0 flex min-w-0 list-none flex-col gap-1 p-0 [&_.ui-outline]:ms-5 [&_.ui-outline]:border-s-2 [&_.ui-outline]:border-border [&_.ui-outline]:ps-2",
        className,
      )}
      data-state="default"
      data-ui-component="outlineList"
      data-variant="default"
    >
      {children}
    </ul>
  );
}
