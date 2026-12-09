import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { TASK_TOOL_GLYPH, type TaskTool } from "./tools.ts";
import { downloadPatch, type TaskPatch } from "./useTaskPatch.ts";

export function ToolContent(
  { patch, tool }: Readonly<{ tool: TaskTool; patch: TaskPatch }>,
) {
  const { translate: t } = useI18n();
  if (tool !== "changes") {
    return (
      <UI.EmptyState
        layout="centered"
        data-ui-region={`tool-${tool}-empty`}
        icon={<UI.IconGlyph name={TASK_TOOL_GLYPH[tool]} size="large" />}
        title={t(`tasks.tools.${tool}.empty.title`)}
        description={t(`tasks.tools.${tool}.empty.body`)}
      />
    );
  }
  return <ChangesContent patch={patch} />;
}

function ChangesContent({ patch }: Readonly<{ patch: TaskPatch }>) {
  const { translate: t } = useI18n();
  if (patch.state === "loading") {
    return (
      <UI.Stack
        gap="compact"
        aria-busy="true"
        role="status"
        aria-label={t("tasks.tools.changes.loading")}
        data-ui-region="tool-changes-loading"
      >
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
      </UI.Stack>
    );
  }
  if (patch.state === "error") {
    return (
      <UI.ErrorState
        data-ui-region="tool-changes-error"
        title={t("tasks.tools.changes.error.title")}
        description={t("tasks.tools.changes.error.body")}
        action={
          <UI.Button variant="outline" onClick={patch.retry}>
            {t("tasks.tools.retry")}
          </UI.Button>
        }
      />
    );
  }
  if (patch.state === "empty") {
    return (
      <UI.EmptyState
        layout="centered"
        data-ui-region="tool-changes-empty"
        icon={<UI.IconGlyph name="code" size="large" />}
        title={t("tasks.tools.changes.empty.title")}
        description={t("tasks.tools.changes.empty.body")}
      />
    );
  }
  return (
    <UI.Stack gap="compact" data-ui-region="tool-changes-saved">
      <UI.Heading level="section">
        {t("tasks.tools.changes.saved.title")}
      </UI.Heading>
      <UI.Text>{t("tasks.tools.changes.saved.body")}</UI.Text>
      <UI.Inline>
        <UI.Button variant="outline" onClick={() => downloadPatch(patch)}>
          {t("tasks.menu.downloadPatch")}
        </UI.Button>
      </UI.Inline>
    </UI.Stack>
  );
}
