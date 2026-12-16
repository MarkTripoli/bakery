import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { StackedRow } from "@/components/ui/data-table";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { type HostRow, sourceOf } from "./check-hosts-state.ts";

export function CheckHostRow(
  { row, trailing }: Readonly<{ row: HostRow; trailing?: ReactNode }>,
) {
  const { translate, locale, timeZone } = useI18n();
  const source = sourceOf(row);
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const date = (value: string) =>
    new Intl.DateTimeFormat(dateLocale, {
      day: "numeric",
      month: "short",
      timeZone,
    }).format(new Date(value));
  const detail = source.kind === "default"
    ? source.foundIn === null ? null : translate(
      "projects.repository.hosts.source.foundIn" as never,
      { file: source.foundIn },
    )
    : source.kind === "added"
    ? source.at === null ? null : translate(
      (source.name === null
        ? "projects.repository.hosts.source.addedOn"
        : "projects.repository.hosts.source.addedBy") as never,
      { name: source.name ?? "", date: date(source.at) },
    )
    : null;
  const badge = source.kind === "default"
    ? (
      <Badge variant="secondary">
        {translate("projects.repository.hosts.source.default" as never)}
      </Badge>
    )
    : source.kind === "new"
    ? (
      <Badge
        variant="secondary"
        className="bg-sky-500/10 text-sky-900 dark:text-sky-200"
      >
        {translate("projects.repository.hosts.source.new" as never)}
      </Badge>
    )
    : null;
  return (
    <div role="listitem">
      <StackedRow
        flush
        data-testid={`check-host-${row.host}`}
        title={
          <span className="font-mono text-sm break-all">{row.host}</span>
        }
        titleLines="wrap"
        status={badge === null && trailing === undefined
          ? undefined
          : (
            <div className="flex flex-wrap items-center gap-2">
              {badge}
              {trailing}
            </div>
          )}
      >
        {detail === null
          ? null
          : <p className="text-sm text-muted-foreground">{detail}</p>}
      </StackedRow>
    </div>
  );
}
