import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "cn";

type SemanticOwnerAttribute =
  | "data-state"
  | "data-ui-component"
  | "data-variant";

type SemanticNativeProps<Props> =
  & Omit<Props, "className" | "style" | SemanticOwnerAttribute>
  & Partial<Record<SemanticOwnerAttribute, never>>;

export type DescriptionListProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    children: ReactNode;
    inset?: "page";
    labels?: "quiet";
  };

export function DescriptionList(
  { children, inset, labels, ...props }: DescriptionListProps,
) {
  return (
    <div
      data-inset={inset}
      data-labels={labels}
      {...props}
      className={cn(
        "group/description-list flex w-full flex-col",
        inset === "page" && "px-4",
      )}
      data-slot="description-list"
      data-state="default"
      data-variant="default"
    >
      {children}
    </div>
  );
}

export type DescriptionItemProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "title">>
  & {
    icon?: ReactNode;
    initial?: string;
    title: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
    actionPlacement?: "end" | "below";
    actionFill?: boolean;
    onSelect?: () => void;
    titleStyle?: "default" | "item";
  };

export function DescriptionItem(
  {
    action,
    actionPlacement = "end",
    actionFill = false,
    titleStyle = "default",
    description,
    icon,
    initial,
    onSelect,
    title,
    ...props
  }: DescriptionItemProps,
) {
  const below = actionPlacement === "below";
  const content = (
    <>
      {initial === undefined
        ? icon === undefined
          ? null
          : (
            <div className="flex shrink-0 items-center text-muted-foreground">
              {icon}
            </div>
          )
        : (
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-sm font-medium"
          >
            {initial}
          </span>
        )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <div
          className={cn(
            "text-sm text-foreground",
            titleStyle === "item"
              ? "font-medium"
              : "font-semibold group-data-[labels=quiet]/description-list:font-normal",
          )}
        >
          {title}
        </div>
        {description
          ? <div className="text-xs text-muted-foreground">{description}</div>
          : null}
      </div>
      {action
        ? (
          <div
            className={cn(
              "flex shrink-0 items-center gap-2",
              below && "max-sm:basis-full",
              below && actionFill && "max-sm:[&>*]:w-full",
            )}
          >
            {action}
          </div>
        )
        : null}
    </>
  );
  const rowClass = cn(
    "flex w-full items-center gap-3 border-b border-border py-3 last:border-b-0",
    below && "max-sm:flex-wrap",
  );
  const shared = {
    "data-action-fill": actionFill ? "true" : undefined,
    "data-action-placement": actionPlacement,
    "data-title-style": titleStyle === "item" ? "item" : undefined,
    "data-slot": "description-item",
    "data-state": "default",
  };
  if (onSelect) {
    return (
      <button
        {...props}
        {...shared}
        className={cn(
          rowClass,
          "cursor-pointer rounded-md px-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
        )}
        onClick={onSelect}
        data-variant="selectable"
        type="button"
      >
        {content}
      </button>
    );
  }
  return (
    <div {...props} {...shared} className={rowClass} data-variant="default">
      {content}
    </div>
  );
}

export type DetailRowProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    children: ReactNode;
    label: ReactNode;
    tone?: "default" | "code" | "positive";
    labelWidth?: "default" | "wide";
    stackOnPhone?: boolean;
  };

export function DetailRow(
  {
    children,
    label,
    labelWidth = "default",
    stackOnPhone = false,
    tone = "default",
    ...props
  }: DetailRowProps,
) {
  return (
    <div
      {...props}
      className={cn(
        "flex items-baseline gap-3 py-1 text-sm pointer-coarse:min-h-11",
        stackOnPhone
          ? "max-sm:flex-col max-sm:gap-0.5 sm:pointer-coarse:items-center"
          : "pointer-coarse:items-center",
      )}
      data-label-width={labelWidth === "wide" ? "wide" : undefined}
      data-stack={stackOnPhone ? "phone" : undefined}
      data-slot="detail-row"
      data-state="default"
      data-variant={tone}
    >
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 text-muted-foreground",
          labelWidth === "wide" ? "w-56" : "w-36",
        )}
      >
        {label}
      </span>
      <span
        className={cn(
          "min-w-0 break-words text-foreground",
          tone === "code" && "font-mono text-xs",
          tone === "positive" && "text-emerald-600 dark:text-emerald-400",
        )}
      >
        {children}
      </span>
    </div>
  );
}
