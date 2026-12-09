import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { TASK_TOOL_GLYPH, type TaskTool } from "./tools.ts";
import { downloadPatch, type TaskPatch } from "./useTaskPatch.ts";
import { usePatchReview } from "../file-viewer/use-patch-review.ts";
import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { runPreviewQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  type PreviewConnectivity,
  RunPreviewCard,
} from "../RunPreviewCard.tsx";

export function ToolContent(
  { patch, tool, at, running = false, taskId, runId, connectivity }: Readonly<{
    tool: TaskTool;
    patch: TaskPatch;
    at: number;
    running?: boolean;
    taskId: string;
    runId: string | null;
    connectivity: PreviewConnectivity;
  }>,
) {
  const { translate: t } = useI18n();
  if (tool === "preview" && runId !== null) {
    return (
      <PreviewContent
        taskId={taskId}
        runId={runId}
        connectivity={connectivity}
      />
    );
  }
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
  return <ChangesContent patch={patch} at={at} running={running} />;
}

function PreviewContent(
  { taskId, runId, connectivity }: Readonly<{
    taskId: string;
    runId: string;
    connectivity: PreviewConnectivity;
  }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const preview = useQuery(runPreviewQueryOptions(api, scope, runId));
  if (preview.isPending) {
    return (
      <UI.PaneSection>
        <UI.Stack
          aria-busy="true"
          aria-label={t("tasks.tools.preview.loading")}
          data-ui-region="tool-preview-loading"
          gap="compact"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </UI.PaneSection>
    );
  }
  if (preview.isError) {
    return (
      <UI.PaneSection>
        <UI.InlineNotice tone="error" data-ui-region="tool-preview-error">
          <UI.Stack gap="compact">
            <UI.Text>{t("tasks.tools.preview.error")}</UI.Text>
            <UI.Inline gap="compact">
              <UI.Button
                variant="outline"
                onClick={() => void preview.refetch()}
              >
                {t("tasks.conversation.retry")}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        </UI.InlineNotice>
      </UI.PaneSection>
    );
  }
  if (preview.data) {
    return (
      <RunPreviewCard
        key={runId}
        runId={runId}
        taskId={taskId}
        connectivity={connectivity}
        insideNamedPanel
      />
    );
  }
  return (
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-preview-empty"
      icon={<UI.IconGlyph name={TASK_TOOL_GLYPH.preview} size="large" />}
      title={t("tasks.tools.preview.empty.title")}
      description={t("tasks.tools.preview.empty.body")}
    />
  );
}

function ChangesContent(
  { patch, at, running }: Readonly<
    { patch: TaskPatch; at: number; running: boolean }
  >,
) {
  const { translate: t } = useI18n();
  const review = usePatchReview();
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
  if (patch.files !== null && patch.files.length > 0) {
    return (
      <UI.ArtifactViewer
        data-ui-region="tool-changes-ready"
        content={{
          kind: "diff",
          documentKey: `${patch.artifactId}:${at}`,
          formatCount: review.formatCount,
          initialPosition: { file: at, scroll: 0 },
          files: review.reviewFiles(patch.files),
          labels: review.labels,
        }}
        frame="bare"
        label={t("tasks.tools.changes.viewer")}
        size="fill"
        toolbar={running && patch.checkpoint
          ? (
            <UI.StatusDot
              tone="information"
              size="small"
              role="status"
              data-ui-region="tool-changes-live"
            >
              {t("tasks.tools.changes.live")}
            </UI.StatusDot>
          )
          : undefined}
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
