import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { TargetFileState } from "./use-task-target.ts";

export function TargetFile(
  { target, onRemove }: {
    readonly target: TargetFileState;
    readonly onRemove: (() => void) | null;
  },
) {
  const { translate: t } = useI18n();
  if (target.state === "none") return null;
  if (target.state === "loading") {
    return (
      <UI.Text variant="muted" role="status">
        {t("tasks.composer.target.loading")}
      </UI.Text>
    );
  }
  if (target.state === "missing") {
    return (
      <UI.Stack gap="compact" data-testid="task-target">
        <UI.InlineNotice tone="error">
          {t("files.version.notFound.title")}.{" "}
          {t("files.version.notFound.description")}
        </UI.InlineNotice>
        {onRemove === null ? null : (
          <UI.Inline gap="compact">
            <UI.Button variant="quiet" type="button" onClick={onRemove}>
              {t("tasks.composer.target.remove")}
            </UI.Button>
          </UI.Inline>
        )}
      </UI.Stack>
    );
  }
  return (
    <UI.Stack
      gap="none"
      role="list"
      aria-label={t("tasks.composer.target.list")}
      data-testid="task-target"
    >
      <div role="listitem">
        <UI.StackedRow
          title={t("tasks.composer.target.row", {
            name: target.name,
            number: target.revision,
          })}
          titleLines="wrap"
        >
          {target.revision < target.currentRevision
            ? (
              <UI.Text variant="muted">
                {t("tasks.composer.target.older", {
                  number: target.revision,
                  current: target.currentRevision,
                })}
              </UI.Text>
            )
            : null}
          {onRemove === null ? null : (
            <UI.Inline gap="compact">
              <UI.Button
                variant="quiet"
                type="button"
                aria-label={t("tasks.composer.target.removeNamed", {
                  name: target.name,
                })}
                onClick={onRemove}
              >
                {t("tasks.composer.target.remove")}
              </UI.Button>
            </UI.Inline>
          )}
        </UI.StackedRow>
      </div>
    </UI.Stack>
  );
}
