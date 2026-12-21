import { ArtifactViewer } from "@/components/artifact-viewer";
import {
  LoadFailedState,
  LoadingRows,
  NothingHereState,
} from "@/components/states";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { TaskChanges } from "./TaskChanges.tsx";
import { TASK_TOOL_ICON, type TaskTool } from "./tools.ts";
import { downloadPatch, type TaskPatch } from "./useTaskPatch.ts";
import { usePatchReview } from "../file-viewer/use-patch-review.ts";

export function ToolContent(
  { patch, tool, at, onReview, running = false }: Readonly<
    {
      tool: Exclude<TaskTool, "preview" | "chat" | "simulator" | "run">;
      patch: TaskPatch;
      at: number;
      onReview: (file: number) => void;
      running?: boolean;
    }
  >,
) {
  const { translate: t } = useI18n();
  if (tool !== "changes") {
    const ToolIcon = TASK_TOOL_ICON[tool];
    return (
      <NothingHereState
        size="panel"
        data-ui-region={`tool-${tool}-empty`}
        icon={<ToolIcon aria-hidden="true" />}
        title={t(`tasks.tools.${tool}.empty.title`)}
        description={t(`tasks.tools.${tool}.empty.body`)}
      />
    );
  }
  return (
    <ChangesContent
      patch={patch}
      at={at}
      onReview={onReview}
      running={running}
    />
  );
}

function ChangesContent(
  { patch, at, onReview, running }: Readonly<
    {
      patch: TaskPatch;
      at: number;
      onReview: (file: number) => void;
      running: boolean;
    }
  >,
) {
  const { translate: t } = useI18n();
  const review = usePatchReview();
  const ChangesIcon = TASK_TOOL_ICON.changes;
  if (patch.state === "loading") {
    return (
      <LoadingRows
        label={t("tasks.tools.changes.loading")}
        data-ui-region="tool-changes-loading"
      />
    );
  }
  if (patch.state === "error") {
    return (
      <LoadFailedState
        size="panel"
        data-ui-region="tool-changes-error"
        title={t("tasks.tools.changes.error.title")}
        description={t("tasks.tools.changes.error.body")}
        action={{ label: t("tasks.tools.retry"), onClick: patch.retry }}
      />
    );
  }
  if (patch.state === "empty") {
    return (
      <NothingHereState
        size="panel"
        data-ui-region="tool-changes-empty"
        icon={<ChangesIcon aria-hidden="true" />}
        title={t("tasks.tools.changes.empty.title")}
        description={t("tasks.tools.changes.empty.body")}
      />
    );
  }
  if (patch.files !== null && patch.files.length > 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <TaskChanges patch={patch} onReview={onReview} />
        <ArtifactViewer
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
              <span
                role="status"
                data-slot="live-mark"
                data-ui-region="tool-changes-live"
                className="inline-flex items-center gap-1.5 font-sans text-xs text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-sky-500"
                />
                {t("tasks.tools.changes.live")}
              </span>
            )
            : undefined}
        />
      </div>
    );
  }
  return (
    <div
      data-slot="changes-saved"
      data-ui-region="tool-changes-saved"
      className="flex flex-col items-start gap-2 font-sans text-sm text-foreground"
    >
      <h2 className="font-medium">{t("tasks.tools.changes.saved.title")}</h2>
      <p className="text-muted-foreground">
        {t("tasks.tools.changes.saved.body")}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={() => downloadPatch(patch)}
      >
        {t("tasks.menu.downloadPatch")}
      </Button>
    </div>
  );
}
