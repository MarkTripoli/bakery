import type { KeyboardEvent, MouseEvent } from "react";
import * as UI from "@bakery/ui";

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
    <UI.Panel padding="flush">
      <UI.Stack
        gap="none"
        role="list"
        aria-label={label}
        onKeyDown={arrowKeys === true ? moveBetweenRows : undefined}
      >
        {rows.map((row) => {
          const badges = row.badge === undefined
            ? null
            : (
              <UI.Inline gap="compact">
                <UI.Badge tone={row.tone ?? "neutral"}>{row.badge}</UI.Badge>
              </UI.Inline>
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
              <UI.SettingsIndexRow
                aria-label={row.openLabel}
                description={row.line}
                href={row.href}
                meta={phone === true
                  ? (
                    <UI.Stack gap="tight">
                      {row.note === "" ? null : row.note}
                      {badges}
                    </UI.Stack>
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
                  ? <UI.Text variant="muted">{row.name}</UI.Text>
                  : row.name}
              />
            </div>
          );
        })}
      </UI.Stack>
    </UI.Panel>
  );
}
