import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AvailablePlugin, InstalledPlugin } from "../../app/plugins.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

const SUCCESS_BADGE =
  "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200";
const BADGE_LOOK = {
  on: { variant: "secondary", className: SUCCESS_BADGE },
  off: { variant: "outline", className: "" },
  notWorking: { variant: "destructive", className: "" },
  updateFailed: { variant: "destructive", className: "" },
} as const;

export type InstalledRow = InstalledPlugin & {
  readonly failedUpdate: string | null;
  readonly mayChange: boolean;
  readonly ownerLabel: string | null;
};

function StackedRow(
  { title, status, children }: {
    readonly title: string;
    readonly status?: ReactNode;
    readonly children: ReactNode;
  },
) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5 py-3">
      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium break-words">{title}</span>
        {status}
      </div>
      {children}
    </div>
  );
}

function badgeKey(row: InstalledRow) {
  return row.failedUpdate !== null && row.state !== "notWorking"
    ? "updateFailed" as const
    : row.state === "ready"
    ? "off" as const
    : row.state;
}

function InstalledAction(
  { row, onManage, onTurnOn, onReviewUpdate }: {
    readonly row: InstalledRow;
    readonly onManage: (row: InstalledRow) => void;
    readonly onTurnOn: (row: InstalledRow) => void;
    readonly onReviewUpdate: (row: InstalledRow) => void;
  },
) {
  const { translate } = useI18n();
  const name = row.name;
  if (row.failedUpdate !== null || row.state === "notWorking") {
    return (
      <Button
        variant="outline"
        className="pointer-coarse:h-11"
        aria-label={translate("settings.plugins.action.seeProblemNamed", {
          name,
        })}
        onClick={() => onManage(row)}
      >
        {translate("settings.plugins.action.seeProblem")}
      </Button>
    );
  }
  if (row.update !== null && row.mayChange && row.state === "on") {
    return (
      <Button
        variant="default"
        className="pointer-coarse:h-11"
        aria-label={translate("settings.plugins.action.reviewUpdateNamed", {
          name,
        })}
        onClick={() => onReviewUpdate(row)}
      >
        {translate("settings.plugins.action.reviewUpdate")}
      </Button>
    );
  }
  if ((row.state === "ready" || row.state === "off") && row.mayChange) {
    return (
      <Button
        variant={row.state === "ready" ? "default" : "outline"}
        className="pointer-coarse:h-11"
        aria-label={translate(
          row.state === "ready"
            ? "settings.plugins.action.turnOnNamed"
            : "settings.plugins.action.manageNamed",
          { name },
        )}
        onClick={() => row.state === "ready" ? onTurnOn(row) : onManage(row)}
      >
        {row.state === "ready"
          ? translate("settings.plugins.action.turnOn")
          : translate("settings.plugins.action.manage")}
      </Button>
    );
  }
  return (
    <Button
      variant="outline"
      className="pointer-coarse:h-11"
      aria-label={translate("settings.plugins.action.manageNamed", { name })}
      onClick={() => onManage(row)}
    >
      {translate("settings.plugins.action.manage")}
    </Button>
  );
}

function installedLine(
  row: InstalledRow,
  translate: ReturnType<typeof useI18n>["translate"],
): string {
  const unknown = row.versionName === "";
  if (row.failedUpdate !== null) {
    return unknown
      ? translate("settings.plugins.line.updateFailedUnknown", {
        next: row.failedUpdate,
      })
      : translate("settings.plugins.line.updateFailed", {
        version: row.versionName,
        next: row.failedUpdate,
      });
  }
  if (row.state === "notWorking") {
    return unknown
      ? translate("settings.plugins.line.notWorkingUnknown")
      : translate("settings.plugins.line.notWorking", {
        version: row.versionName,
      });
  }
  if (row.update !== null && row.state === "on") {
    return unknown
      ? translate("settings.plugins.line.updateAvailableUnknown", {
        next: row.update.versionName,
      })
      : translate("settings.plugins.line.updateAvailable", {
        version: row.versionName,
        next: row.update.versionName,
      });
  }
  return unknown ? "" : translate("settings.plugins.line.version", {
    version: row.versionName,
  });
}

function scopeLabel(
  row: InstalledRow,
  translate: ReturnType<typeof useI18n>["translate"],
): string {
  return row.scope === "organization"
    ? translate("settings.plugins.scope.organization")
    : row.ownerLabel === null
    ? translate("settings.plugins.scope.personal")
    : translate("settings.plugins.scope.personalOf", { name: row.ownerLabel });
}

export function InstalledList(
  { rows, phone, onManage, onTurnOn, onReviewUpdate }: {
    readonly rows: readonly InstalledRow[];
    readonly phone: boolean;
    readonly onManage: (row: InstalledRow) => void;
    readonly onTurnOn: (row: InstalledRow) => void;
    readonly onReviewUpdate: (row: InstalledRow) => void;
  },
) {
  const { translate } = useI18n();
  const badge = (row: InstalledRow) => {
    const key = badgeKey(row);
    return (
      <Badge
        variant={BADGE_LOOK[key].variant}
        className={BADGE_LOOK[key].className}
      >
        {translate(`settings.plugins.state.${key}`)}
      </Badge>
    );
  };
  const action = (row: InstalledRow) => (
    <InstalledAction
      row={row}
      onManage={onManage}
      onTurnOn={onTurnOn}
      onReviewUpdate={onReviewUpdate}
    />
  );
  if (phone) {
    return (
      <div
        className="flex flex-col divide-y"
        role="list"
        aria-label={translate("settings.plugins.installed.caption")}
      >
        {rows.map((row) => (
          <div
            key={row.installId}
            role="listitem"
            data-plugin-install={row.installId}
          >
            <StackedRow title={row.name} status={badge(row)}>
              {installedLine(row, translate) === ""
                ? null
                : (
                  <p className="text-xs text-muted-foreground">
                    {installedLine(row, translate)}
                  </p>
                )}
              <p className="text-xs text-muted-foreground">
                {translate("settings.plugins.line.for", {
                  scope: scopeLabel(row, translate),
                })}
              </p>
              {action(row)}
            </StackedRow>
          </div>
        ))}
      </div>
    );
  }
  return (
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <caption className="sr-only">
        {translate("settings.plugins.installed.caption")}
      </caption>
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th className="w-[38%] py-2 pr-3 font-normal" scope="col">
            {translate("settings.plugins.column.plugin")}
          </th>
          <th className="w-[14%] py-2 pr-3 font-normal" scope="col">
            {translate("settings.plugins.column.status")}
          </th>
          <th className="w-[16%] py-2 pr-3 font-normal" scope="col">
            {translate("settings.plugins.column.for")}
          </th>
          <th className="py-2 text-right font-normal" scope="col">
            {translate("settings.plugins.column.action")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.installId}
            className="border-t border-border/60 align-middle"
            data-plugin-install={row.installId}
          >
            <td className="py-3 pr-3">
              <div className="flex min-w-0 flex-col">
                <p className="text-sm font-medium break-words">{row.name}</p>
                {installedLine(row, translate) === ""
                  ? null
                  : (
                    <p className="text-xs text-muted-foreground">
                      {installedLine(row, translate)}
                    </p>
                  )}
              </div>
            </td>
            <td className="py-3 pr-3">{badge(row)}</td>
            <td className="py-3 pr-3">
              <p className="text-sm">{scopeLabel(row, translate)}</p>
            </td>
            <td className="py-3 text-right">{action(row)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AvailableList(
  { rows, phone, mayInstall, onInstall }: {
    readonly rows: readonly AvailablePlugin[];
    readonly phone: boolean;
    readonly mayInstall: boolean;
    readonly onInstall: (row: AvailablePlugin) => void;
  },
) {
  const { locale, timeZone, translate } = useI18n();
  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const line = (row: AvailablePlugin) =>
    translate("settings.plugins.line.available", {
      version: row.versionName,
      when: when(row.publishedAt),
    });
  const action = (row: AvailablePlugin) =>
    mayInstall
      ? (
        <Button
          variant="outline"
          className="pointer-coarse:h-11"
          aria-label={translate("settings.plugins.action.installNamed", {
            name: row.name,
          })}
          onClick={() => onInstall(row)}
        >
          {translate("settings.plugins.action.install")}
        </Button>
      )
      : null;
  const detail = (row: AvailablePlugin) => (
    <div className="flex min-w-0 flex-col">
      <p className="text-xs text-muted-foreground">{line(row)}</p>
      {row.havePrivately
        ? (
          <p className="text-xs text-muted-foreground">
            {translate("settings.plugins.line.havePrivately")}
          </p>
        )
        : null}
    </div>
  );
  if (phone) {
    return (
      <div
        className="flex flex-col divide-y"
        role="list"
        aria-label={translate("settings.plugins.available.caption")}
      >
        {rows.map((row) => (
          <div
            key={row.packageId}
            role="listitem"
            data-plugin-package={row.packageId}
          >
            <StackedRow title={row.name}>
              {detail(row)}
              {action(row)}
            </StackedRow>
          </div>
        ))}
      </div>
    );
  }
  return (
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <caption className="sr-only">
        {translate("settings.plugins.available.caption")}
      </caption>
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th className="w-[70%] py-2 pr-3 font-normal" scope="col">
            {translate("settings.plugins.column.plugin")}
          </th>
          <th className="py-2 text-right font-normal" scope="col">
            {translate("settings.plugins.column.action")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.packageId}
            className="border-t border-border/60 align-middle"
            data-plugin-package={row.packageId}
          >
            <td className="py-3 pr-3">
              <div className="flex min-w-0 flex-col">
                <p className="text-sm font-medium break-words">{row.name}</p>
                {detail(row)}
              </div>
            </td>
            <td className="py-3 text-right">{action(row)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
