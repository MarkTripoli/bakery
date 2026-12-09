import * as UI from "@bakery/ui";
import { formatNumber } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { TaskPatch } from "./useTaskPatch.ts";

const SHOWN_FILES = 5;

export function TaskChanges(
  { patch, onReview }: Readonly<{
    patch: TaskPatch;
    onReview: (file: number) => void;
  }>,
) {
  const { translate: t, locale } = useI18n();
  if (patch.state !== "ready") return null;
  const files = patch.files;
  if (files === null) {
    return (
      <UI.Panel data-ui-region="task-changes">
        <UI.Inline variant="between">
          <UI.Stack gap="none">
            <UI.Heading level="section">
              {t("tasks.changes.heading")}
            </UI.Heading>
            <UI.Text variant="caption">
              {t("tasks.tools.changes.saved.title")}
            </UI.Text>
          </UI.Stack>
          <UI.Button variant="outline" onClick={() => onReview(0)}>
            {t("tasks.changes.review")}
          </UI.Button>
        </UI.Inline>
      </UI.Panel>
    );
  }
  if (files.length === 0) return null;
  const count = (value: number) => formatNumber(value, locale);
  return (
    <UI.Panel data-ui-region="task-changes">
      <UI.Stack gap="compact">
        <UI.Inline variant="between">
          <UI.Heading level="section">{t("tasks.changes.heading")}</UI.Heading>
          <UI.Button variant="outline" onClick={() => onReview(0)}>
            {t("tasks.changes.review")}
          </UI.Button>
        </UI.Inline>
        <UI.Text variant="caption">
          {t("tasks.changes.summary", {
            files: count(files.length),
            added: count(files.reduce((sum, file) => sum + file.added, 0)),
            removed: count(files.reduce((sum, file) => sum + file.removed, 0)),
          })}
        </UI.Text>
        <UI.Stack gap="none" role="list">
          {files.slice(0, SHOWN_FILES).map((file, position) => (
            <UI.ListRow
              key={file.path}
              role="listitem"
              title={file.path}
              titleEnd={undefined}
              controlLabel={t("tasks.changes.openFile", { path: file.path })}
              detail={file.binary
                ? t("tasks.fileViewer.diff.binary")
                : t("tasks.changes.fileCounts", {
                  added: count(file.added),
                  removed: count(file.removed),
                })}
              onSelect={() => onReview(position)}
            />
          ))}
        </UI.Stack>
        {files.length > SHOWN_FILES && (
          <UI.Text variant="caption">
            {t("tasks.changes.more", {
              count: count(files.length - SHOWN_FILES),
            })}
          </UI.Text>
        )}
      </UI.Stack>
    </UI.Panel>
  );
}
