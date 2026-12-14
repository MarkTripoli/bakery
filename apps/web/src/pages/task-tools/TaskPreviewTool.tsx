import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
    <UI.Stack gap="standard" data-ui-region="tool-preview-command">
      <UI.Heading level="section">
        {translate(
          (mode.set
            ? "tasks.preview.command.set"
            : "tasks.preview.command.change") as never,
        )}
      </UI.Heading>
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
      >
        {translate("tasks.preview.command.form.settings" as never)}
        <OpensInNewTab />
      </RouterLink>
    </UI.Stack>
  );
}

export function TaskPreviewTool(props: TaskPreviewToolProps) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <UI.Stack gap="none" data-ui-region="tool-preview">
      {notice === null ? null : (
        <UI.InlineNotice
          data-testid="preview-command-reset-notice"
          tone="success"
          onDismiss={() => setNotice(null)}
        >
          {notice}
        </UI.InlineNotice>
      )}
      <TaskPreviewPanel {...props} onReset={setNotice} />
    </UI.Stack>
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
