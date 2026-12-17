import type { KeyboardEvent, MouseEvent } from "react";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

export type LibraryRow = {
  readonly id: string;
  readonly name: string;
  readonly line: string;
  readonly badge?: string;
  readonly tone?: "neutral" | "success" | "warning" | "danger" | "information";
  readonly note: string;
  readonly href: string;
  readonly openLabel: string;
  readonly muted?: boolean;
};

const BADGE_TONE = {
  neutral: "",
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  information: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
} as const;

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const links = [
    ...document.querySelectorAll<HTMLElement>("[data-arrow-row] a"),
  ];
  const at = links.indexOf(event.target as HTMLElement);
  const next = at < 0
    ? undefined
    : links[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

export function LibraryRows(
  {
    arrowKeys,
    idAttribute = "data-library-id",
    label,
    onNavigate,
    phone,
    rows,
  }: {
    readonly arrowKeys?: boolean;
    readonly idAttribute?: "data-library-id" | "data-skill" | "data-run";
    readonly phone?: boolean;
    readonly label: string;
    readonly onNavigate: (row: LibraryRow) => void;
    readonly rows: readonly LibraryRow[];
  },
) {
  return (
    <Card className="gap-0 py-0">
      <div
        className="flex flex-col px-4"
        role="list"
        aria-label={label}
        onKeyDown={arrowKeys === true ? moveBetweenRows : undefined}
      >
        {rows.map((row) => {
          const badges = row.badge === undefined
            ? null
            : (
              <div className="flex flex-wrap items-center gap-2">
                {row.tone === "danger"
                  ? <Badge variant="destructive">{row.badge}</Badge>
                  : (
                    <Badge
                      className={BADGE_TONE[row.tone ?? "neutral"]}
                      variant="secondary"
                    >
                      {row.badge}
                    </Badge>
                  )}
              </div>
            );
          return (
            <div
              key={row.id}
              className="border-b border-border last:border-b-0"
              role="listitem"
              data-arrow-row={arrowKeys === true ? "" : undefined}
              data-library-id={idAttribute === "data-library-id"
                ? row.id
                : undefined}
              data-skill={idAttribute === "data-skill" ? row.id : undefined}
              data-run={idAttribute === "data-run" ? row.id : undefined}
            >
              <a
                aria-label={row.openLabel}
                className="flex min-h-11 items-center gap-3 py-3 text-foreground outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                data-slot="library-row"
                href={row.href}
                onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                  if (
                    event.metaKey || event.ctrlKey || event.shiftKey ||
                    event.button !== 0
                  ) return;
                  event.preventDefault();
                  onNavigate(row);
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={row.muted === true
                      ? "truncate text-sm font-medium text-foreground/70"
                      : "truncate text-sm font-medium"}
                  >
                    {row.name}
                  </span>
                  {row.line === ""
                    ? null
                    : (
                      <span className="text-sm text-muted-foreground">
                        {row.line}
                      </span>
                    )}
                  {phone === true
                    ? (
                      <span className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {row.note === "" ? null : row.note}
                        {badges}
                      </span>
                    )
                    : row.note === ""
                    ? null
                    : (
                      <span className="text-xs text-muted-foreground">
                        {row.note}
                      </span>
                    )}
                </span>
                {phone === true ? null : badges}
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </a>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
