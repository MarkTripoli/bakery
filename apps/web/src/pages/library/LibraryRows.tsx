import type { KeyboardEvent, MouseEvent } from "react";
import { SettingsIndexRow } from "@bakery/ui";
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
              role="listitem"
              data-arrow-row={arrowKeys === true ? "" : undefined}
              data-library-id={idAttribute === "data-library-id"
                ? row.id
                : undefined}
              data-skill={idAttribute === "data-skill" ? row.id : undefined}
              data-run={idAttribute === "data-run" ? row.id : undefined}
            >
              <SettingsIndexRow
                aria-label={row.openLabel}
                description={row.line}
                href={row.href}
                meta={phone === true
                  ? (
                    <div className="flex flex-col gap-1">
                      {row.note === "" ? null : row.note}
                      {badges}
                    </div>
                  )
                  : row.note === ""
                  ? undefined
                  : row.note}
                onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                  if (
                    event.metaKey || event.ctrlKey || event.shiftKey ||
                    event.button !== 0
                  ) return;
                  event.preventDefault();
                  onNavigate(row);
                }}
                summary={phone === true ? undefined : badges}
                title={row.muted === true
                  ? <span className="text-foreground/70">{row.name}</span>
                  : row.name}
              />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
