import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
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
      <UI.Badge tone="neutral">
        {translate("projects.repository.hosts.source.default" as never)}
      </UI.Badge>
    )
    : source.kind === "new"
    ? (
      <UI.Badge tone="information">
        {translate("projects.repository.hosts.source.new" as never)}
      </UI.Badge>
    )
    : null;
  return (
    <div role="listitem">
      <UI.StackedRow
        flush
        data-testid={`check-host-${row.host}`}
        title={
          <UI.DataText variant="code" state="wrapped">{row.host}</UI.DataText>
        }
        titleLines="wrap"
        status={badge === null && trailing === undefined
          ? undefined
          : (
            <UI.Inline gap="compact">
              {badge}
              {trailing}
            </UI.Inline>
          )}
      >
        {detail === null ? null : <UI.Text variant="muted">{detail}</UI.Text>}
      </UI.StackedRow>
    </div>
  );
}
