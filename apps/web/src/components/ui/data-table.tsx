import {
  type HTMLAttributes,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

type OwnerAttribute = "data-state" | "data-ui-component" | "data-variant";

type NativeProps<Props> =
  & Omit<Props, "className" | "style" | OwnerAttribute>
  & Partial<Record<OwnerAttribute, never>>;

function withoutOwnerProps<Props extends object>(
  props: Props,
): Omit<Props, OwnerAttribute> {
  const {
    "data-state": _state,
    "data-ui-component": _component,
    "data-variant": _variant,
    ...nativeProps
  } = props as Props & Partial<Record<OwnerAttribute, unknown>>;
  return nativeProps;
}

export type DataTableColumn<Row> = {
  cell: (row: Row) => ReactNode;
  header: ReactNode;
  id: string;
  sortable?: boolean;
  width?: string;
  align?: "start" | "end";
  nowrap?: boolean;
  rowHeader?: boolean;
};

export type DataTableProps<Row> = {
  caption: string;
  captionHidden?: boolean;
  columns: DataTableColumn<Row>[];
  headingsHidden?: boolean;
  emptyMessage?: ReactNode;
  error?: ReactNode;
  getRowKey: (row: Row) => string;
  getRowAttributes?: (row: Row) => Record<`data-${string}`, string>;
  onSort?: (id: string) => void;
  rows: Row[];
  sort?: { direction: "ascending" | "descending"; id: string };
  state?:
    | "loading"
    | "empty"
    | "ready"
    | "error"
    | "sorting"
    | "stale"
    | "long-content";
  variant?: "table" | "sheetList" | "ruled";
  inset?: "none" | "page" | "edge";
  rowSize?: "single" | "double" | "auto";
  onSelectRow?: (row: Row) => void;
  selectedRowKey?: string | null;
  rowLinks?: boolean;
  textRows?: boolean;
};

export function DataTable<Row>(
  {
    caption,
    captionHidden = false,
    headingsHidden = false,
    columns,
    emptyMessage = "No results.",
    error,
    getRowAttributes,
    getRowKey,
    onSort,
    rows,
    inset = "none",
    onSelectRow,
    rowLinks = false,
    rowSize = "single",
    selectedRowKey = null,
    sort,
    state = "ready",
    textRows = false,
    variant = "table",
  }: DataTableProps<Row>,
) {
  if (state === "error") {
    return (
      <div
        className="w-full rounded-md border border-destructive/40 px-4 py-3 text-sm text-destructive"
        data-slot="data-table"
        data-state={state}
        data-variant={variant}
      >
        <p role="alert">{error ?? "Unable to load results."}</p>
      </div>
    );
  }
  const ruled = variant === "ruled";
  const hideCaption = captionHidden || ruled;
  const cellInset = ruled && inset === "edge" ? "px-6" : "px-3";
  return (
    <div
      aria-label={caption}
      className={cn(
        "relative w-full overflow-x-auto rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        ruled && inset === "page" && "px-8",
        variant === "table" && "border border-border",
      )}
      data-caption={hideCaption ? "hidden" : undefined}
      data-headings={headingsHidden ? "hidden" : undefined}
      data-inset={ruled ? inset : undefined}
      data-row-links={rowLinks ? "true" : undefined}
      data-rows={ruled ? rowSize : undefined}
      data-slot="data-table"
      data-state={state}
      data-text-rows={textRows ? "true" : undefined}
      data-variant={variant}
      tabIndex={0}
    >
      {state === "stale"
        ? (
          <p className="px-3 py-2 text-xs text-muted-foreground" role="status">
            Showing stale results.
          </p>
        )
        : null}
      <table
        aria-busy={state === "loading" || state === "sorting" || undefined}
        className={cn(
          "w-full caption-bottom border-collapse text-sm max-md:block",
          columns.some((column) => column.width) && "table-fixed",
        )}
      >
        <caption
          className={hideCaption
            ? "sr-only"
            : "px-3 py-2 text-left text-xs text-muted-foreground"}
        >
          {caption}
        </caption>
        {columns.some((column) => column.width)
          ? (
            <colgroup>
              {columns.map((column) => (
                <col
                  key={column.id}
                  style={column.width ? { width: column.width } : undefined}
                />
              ))}
            </colgroup>
          )
          : null}
        <thead className={headingsHidden ? "sr-only" : "max-md:sr-only"}>
          <tr className="border-b border-border">
            {columns.map((column) => (
              <th
                aria-sort={sort?.id === column.id ? sort.direction : undefined}
                className={cn(
                  "h-9 py-2 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground",
                  cellInset,
                  column.align === "end" && "text-right",
                )}
                data-align={column.align}
                key={column.id}
                style={column.width ? { width: column.width } : undefined}
                scope="col"
              >
                {column.sortable
                  ? (
                    <button
                      className="inline-flex items-center gap-1 rounded-sm font-medium hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      onClick={() => onSort?.(column.id)}
                      type="button"
                    >
                      {column.header}
                    </button>
                  )
                  : column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {state === "loading"
            ? (
              <tr>
                <td
                  className={cn("py-3 text-muted-foreground", cellInset)}
                  colSpan={columns.length}
                >
                  Loading…
                </td>
              </tr>
            )
            : rows.length
            ? rows.map((row) => {
              const attributes = getRowAttributes?.(row);
              const selected = selectedRowKey === getRowKey(row)
                ? "true"
                : attributes?.["data-selected"];
              return (
                <tr
                  className="border-b border-border last:border-b-0 data-[selected=true]:bg-muted/60 hover:bg-[var(--muted)] max-md:flex max-md:flex-wrap max-md:items-baseline max-md:gap-x-3 max-md:gap-y-1 max-md:py-3"
                  data-phone-row="list"
                  key={getRowKey(row)}
                  {...attributes}
                  data-selected={selected}
                >
                  {columns.map((column, index) => {
                    const Cell = column.rowHeader ? "th" : "td";
                    return (
                      <Cell
                        className={cn(
                          "py-2.5 text-left align-top font-normal wrap-anywhere max-md:block max-md:py-0 max-md:text-left",
                          cellInset,
                          index === 0 && "max-md:basis-full",
                          column.align === "end" && "md:text-right",
                          column.nowrap && "md:whitespace-nowrap",
                          column.rowHeader && "font-medium",
                        )}
                        data-align={column.align}
                        data-nowrap={column.nowrap || undefined}
                        key={column.id}
                        scope={column.rowHeader ? "row" : undefined}
                      >
                        {index === 0 && onSelectRow
                          ? (
                            <button
                              aria-pressed={selectedRowKey === getRowKey(row)}
                              className="w-full rounded-sm text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                              data-slot="data-table-select"
                              onClick={() => onSelectRow(row)}
                              type="button"
                            >
                              {column.cell(row)}
                            </button>
                          )
                          : column.cell(row)}
                      </Cell>
                    );
                  })}
                </tr>
              );
            })
            : (
              <tr>
                <td
                  className={cn("py-3 text-muted-foreground", cellInset)}
                  colSpan={columns.length}
                >
                  {emptyMessage}
                </td>
              </tr>
            )}
        </tbody>
      </table>
    </div>
  );
}

export type StackedRowProps =
  & NativeProps<Omit<HTMLAttributes<HTMLElement>, "title">>
  & {
    leading?: ReactNode;
    linked?: boolean;
    children?: ReactNode;
    status?: ReactNode;
    title: ReactNode;
    flush?: boolean;
    selected?: boolean;
    titleLines?: "one" | "wrap" | "clamp";
  };

export function StackedRow(
  {
    children,
    flush = false,
    leading,
    linked = false,
    selected = false,
    status,
    title,
    titleLines = "one",
    ...unsafeProps
  }: StackedRowProps,
) {
  const props = withoutOwnerProps(unsafeProps);
  return (
    <article
      className={cn(
        "flex items-start gap-3 border-b border-border py-3 text-sm last:border-b-0 data-[selected=true]:bg-muted/60",
        flush ? "px-0" : "px-4",
      )}
      {...props}
      data-inset={flush ? "none" : undefined}
      data-leading={leading ? "true" : undefined}
      data-linked={linked ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-slot="stacked-row"
      data-state="default"
      data-title-lines={titleLines === "one" ? undefined : titleLines}
      data-variant="default"
    >
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <span
            className={cn(
              "min-w-0 font-medium",
              titleLines === "one" && "truncate",
              titleLines === "clamp" && "line-clamp-2",
            )}
          >
            {title}
          </span>
          {status}
        </div>
        {children}
      </div>
    </article>
  );
}

export type CellStackProps =
  & NativeProps<HTMLAttributes<HTMLSpanElement>>
  & {
    detail?: ReactNode;
    icon?: ReactNode;
    title: ReactNode;
  };

export function CellStack(
  { detail, icon, title, ...unsafeProps }: CellStackProps,
) {
  const props = withoutOwnerProps(unsafeProps);
  return (
    <span
      className="flex min-w-0 items-start gap-2"
      {...props}
      data-slot="cell-stack"
      data-state="default"
      data-variant={icon ? "icon" : "plain"}
    >
      {icon
        ? (
          <span className="mt-0.5 flex shrink-0 text-muted-foreground [&_svg]:size-4">
            {icon}
          </span>
        )
        : null}
      <span className="flex min-w-0 flex-col">
        <span className="font-medium wrap-anywhere">{title}</span>
        {detail
          ? (
            <span className="text-xs text-muted-foreground wrap-anywhere">
              {detail}
            </span>
          )
          : null}
      </span>
    </span>
  );
}

export type ExpandableTextProps =
  & Omit<NativeProps<HTMLAttributes<HTMLDivElement>>, "children">
  & {
    children: string;
    showLabel: string;
    hideLabel: string;
    showControlLabel?: string;
    hideControlLabel?: string;
    variant?:
      | "body"
      | "caption"
      | "hint"
      | "muted"
      | "strong"
      | "hintInk"
      | "captionInk"
      | "positive"
      | "error"
      | "warning"
      | "field-preview"
      | "responsive-hint";
    lines?: 2 | 3 | 6;
    defaultExpanded?: boolean;
  };

const CLAMP_CLASS = {
  2: "line-clamp-2",
  3: "line-clamp-3",
  6: "line-clamp-6",
} as const;

const TEXT_VARIANT_CLASS = {
  body: "text-sm",
  muted: "text-sm text-muted-foreground",
  caption: "text-xs text-muted-foreground",
  strong: "text-sm font-medium",
  hint: "text-xs text-muted-foreground",
  hintInk: "text-xs text-foreground",
  captionInk: "text-xs text-foreground",
  positive: "text-sm text-emerald-700 dark:text-emerald-400",
  error: "text-sm text-destructive",
  warning: "text-sm text-amber-700 dark:text-amber-400",
  "field-preview": "text-sm text-muted-foreground",
  "responsive-hint": "text-xs text-muted-foreground",
} as const;

export function ExpandableText(
  {
    children,
    defaultExpanded = false,
    hideControlLabel,
    hideLabel,
    lines = 2,
    showControlLabel,
    showLabel,
    variant = "muted",
    ...unsafeProps
  }: ExpandableTextProps,
) {
  const props = withoutOwnerProps(unsafeProps);
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [cut, setCut] = useState(false);

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text) return;
    const measure = () => {
      const line = parseFloat(getComputedStyle(text).lineHeight);
      setCut(
        Number.isFinite(line)
          ? text.scrollHeight > lines * line + 1
          : text.scrollHeight > text.clientHeight + 1,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children, expanded, lines]);

  return (
    <div
      className="flex flex-col items-start gap-1"
      {...props}
      data-cut={cut ? "true" : undefined}
      data-slot="expandable-text"
      data-state={expanded ? "expanded" : "collapsed"}
      data-variant="default"
    >
      <p
        className={cn(
          TEXT_VARIANT_CLASS[variant],
          !expanded && CLAMP_CLASS[lines],
        )}
        id={textId}
        ref={textRef}
      >
        {children}
      </p>
      {cut
        ? (
          <Button
            aria-controls={textId}
            aria-expanded={expanded}
            aria-label={expanded
              ? hideControlLabel ?? hideLabel
              : showControlLabel ?? showLabel}
            onClick={() => setExpanded((open) => !open)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {expanded ? hideLabel : showLabel}
          </Button>
        )
        : null}
    </div>
  );
}
