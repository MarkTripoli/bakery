import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IN_NEW_TAB, OpensInNewTab } from "./elsewhere.tsx";
import type {
  RepositoryPreviewCommandResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { effectiveAccessQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { PreviewCommandForm } from "../projects/PreviewCommandForm.tsx";
import {
  PreviewIdle,
  PreviewLoadFailed,
  PreviewLoading,
  PreviewNoCommand,
  PreviewNoRepository,
  PreviewOffline,
  PreviewReady,
  PreviewStarting,
  PreviewStopped,
} from "./TaskPreviewViews.tsx";
import { useTaskPreview } from "./use-task-preview.ts";

type CommandFormMode = Readonly<{ focusPort: boolean; set: boolean }>;

function CommandFormView(
  { repository, saved, mode, onSaved, onReset, onCancel, onReload }: Readonly<{
    repository: RepositoryResponse;
    saved: RepositoryPreviewCommandResponse;
    mode: CommandFormMode;
    onSaved: () => void;
    onReset: (message: string) => void;
    onCancel: () => void;
    onReload: () => Promise<RepositoryPreviewCommandResponse | undefined>;
  }>,
) {
  const { translate } = useI18n();
  return (
    <div className="flex flex-col gap-4" data-ui-region="tool-preview-command">
      <h2 className="text-base font-semibold">
        {translate(
          (mode.set
            ? "tasks.preview.command.set"
            : "tasks.preview.command.change") as never,
        )}
      </h2>
      <PreviewCommandForm
        repository={repository}
        repositoryLabel={`${repository.owner}/${repository.name}`}
        saved={saved}
        submitLabel={translate("tasks.preview.command.form.save" as never)}
        focusPort={mode.focusPort}
        onSaved={onSaved}
        onReset={onReset}
        onCancel={onCancel}
        onReload={onReload}
      />
      <RouterLink
        params={{ repositoryId: repository.id }}
        search={{ check: undefined, settings: true }}
        to="/projects/repositories/$repositoryId"
        {...IN_NEW_TAB}
        rel="noopener noreferrer"
      >
        {translate("tasks.preview.command.form.settings" as never)}
        <ExternalLinkIcon
          aria-hidden="true"
          className="ml-0.5 inline size-3.5"
        />
        <OpensInNewTab />
      </RouterLink>
    </div>
  );
}

export function TaskPreviewTool(props: TaskPreviewToolProps) {
  const { translate } = useI18n();
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div
      className="flex min-h-0 flex-auto flex-col px-4"
      data-ui-region="tool-preview"
    >
      {notice === null ? null : (
        <Alert
          data-testid="preview-command-reset-notice"
          role="status"
          className="pr-12"
        >
          <AlertDescription>{notice}</AlertDescription>
          <Button
            aria-label={translate("core.actions.dismiss")}
            className="absolute top-2 right-2"
            onClick={() => setNotice(null)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </Alert>
      )}
      <TaskPreviewPanel {...props} onReset={setNotice} />
    </div>
  );
}

type TaskPreviewToolProps = Readonly<{
  taskId: string;
  taskTitle: string;
  repositoryId: string | null;
  repository: RepositoryResponse | undefined;
}>;

function TaskPreviewPanel(
  { taskId, taskTitle, repositoryId, repository, onReset }: Readonly<
    TaskPreviewToolProps & { onReset: (message: string) => void }
  >,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const preview = useTaskPreview(taskId, repositoryId);
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const admin = access.data?.role === "admin" &&
    repository?.archivedAt === null;
  const [form, setForm] = useState<CommandFormMode | null>(null);
  const name = repository ? `${repository.owner}/${repository.name}` : "";
  const { panel } = preview;
  const openForm = (mode: CommandFormMode) => {
    preview.clearFailure();
    setForm(mode);
  };

  if (form !== null && repository && preview.command) {
    return (
      <CommandFormView
        repository={repository}
        saved={preview.command}
        mode={form}
        onSaved={() => {
          setForm(null);
          void preview.start();
        }}
        onReset={onReset}
        onCancel={() => setForm(null)}
        onReload={preview.refreshCommand}
      />
    );
  }
  switch (panel.kind) {
    case "loading":
      return <PreviewLoading />;
    case "loadFailed":
      return <PreviewLoadFailed onRetry={preview.reload} />;
    case "noRepository":
      return <PreviewNoRepository />;
    case "noCommand":
      return (
        <PreviewNoCommand
          repository={name}
          defaultRead={panel.defaultRead}
          admin={admin}
          onSet={() => openForm({ focusPort: false, set: true })}
        />
      );
    case "idle":
      return (
        <PreviewIdle
          command={panel.command}
          repository={name}
          machine={preview.machine}
          admin={admin}
          pending={preview.pending}
          failure={preview.failure}
          onStart={() => void preview.start()}
          onChange={() => openForm({ focusPort: false, set: false })}
        />
      );
    case "starting":
      return (
        <PreviewStarting
          start={panel.start}
          pending={preview.pending}
          failure={preview.failure}
          onStop={() => void preview.stop()}
        />
      );
    case "ready":
      return (
        <PreviewReady
          start={panel.start}
          title={taskTitle}
          serverAdmin={access.data?.role === "admin"}
          pending={preview.pending}
          failure={preview.failure}
          onStop={() => void preview.stop()}
        />
      );
    case "offline":
      return (
        <PreviewOffline
          machine={panel.start.machineName}
          pending={preview.pending}
          failure={preview.failure}
          onStartAgain={() => void preview.start()}
        />
      );
    case "portNotFound":
    case "exited":
    case "failed":
      return (
        <PreviewStopped
          kind={panel.kind}
          start={panel.start}
          admin={admin}
          pending={preview.pending}
          failure={preview.failure}
          onStartAgain={() => void preview.start()}
          onChange={() => openForm({ focusPort: false, set: false })}
          onSetPort={() => openForm({ focusPort: true, set: false })}
        />
      );
  }
}
