import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type SettingsRowTone = "ok" | "warn" | "off";

const SUMMARY_TONE: Readonly<Record<SettingsRowTone, string>> = {
  ok: "text-success",
  warn: "text-warning",
  off: "text-muted-foreground",
};

const InList = createContext(false);

export function SettingsRowList(
  { label, children, className, ...props }:
    & Omit<ComponentProps<"div">, "role">
    & Readonly<{ label: string; children: ReactNode }>,
) {
  return (
    <div
      {...props}
      aria-label={label}
      className={cn("flex min-w-0 flex-col", className)}
      role="list"
    >
      <InList.Provider value>{children}</InList.Provider>
    </div>
  );
}

export function SettingsRow(
  {
    href,
    icon,
    title,
    description,
    meta,
    summary,
    tone,
    actions,
    onClick,
    ...props
  }: Readonly<{
    href?: string;
    icon?: ReactNode;
    title: ReactNode;
    description?: ReactNode;
    meta?: ReactNode;
    summary?: ReactNode;
    tone?: SettingsRowTone;
    actions?: ReactNode;
    onClick?: ComponentProps<"a">["onClick"];
    "data-testid"?: string;
  }>,
) {
  const listed = useContext(InList);
  const content = (
    <>
      {icon
        ? (
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg:not([class*='size-'])]:size-4"
          >
            {icon}
          </span>
        )
        : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium break-words text-foreground">
          {title}
        </span>
        {description
          ? (
            <span className="text-sm break-words text-muted-foreground">
              {description}
            </span>
          )
          : null}
        {meta
          ? <span className="text-xs text-muted-foreground">{meta}</span>
          : null}
      </span>
      {summary
        ? (
          <span
            className={cn(
              "shrink-0 text-xs",
              tone ? SUMMARY_TONE[tone] : "text-muted-foreground",
            )}
            data-tone={tone}
          >
            {summary}
          </span>
        )
        : null}
      {actions
        ? (
          <span className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </span>
        )
        : null}
      {href === undefined ? null : (
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
    </>
  );
  const rowClass =
    "flex min-w-0 flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0 sm:flex-nowrap md:px-6";
  const row = href === undefined
    ? (
      <div {...props} className={rowClass} data-slot="settings-row">
        {content}
      </div>
    )
    : (
      <a
        {...props}
        className={cn(
          rowClass,
          "text-foreground no-underline outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
        )}
        data-slot="settings-row"
        href={href}
        onClick={onClick}
      >
        {content}
      </a>
    );
  return listed
    ? (
      <div
        className="border-b last:border-b-0 [&>*]:border-b-0"
        role="listitem"
      >
        {row}
      </div>
    )
    : row;
}
