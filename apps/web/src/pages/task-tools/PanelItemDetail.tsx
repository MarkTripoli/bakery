import { type ReactNode, useEffect } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { formatDate } from "@bakery/i18n";
import { Badge } from "@/components/ui/badge";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import {
  LoadFailedState,
  LoadingRows,
  MutedLine,
  NothingHereState,
} from "@/components/states";
import { useBakeryApi } from "../../api/context.tsx";
import {
  externalTicketQueryOptions,
  memoryQueryOptions,
  repositoryQueryOptions,
  storageFileAtVersionQueryOptions,
  storageFileVersionsQueryOptions,
  taskQueryOptions,
  workerAgentsListQueryOptions,
  workerQueryOptions,
  workflowQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { FilePreview } from "../files/FilePreview.tsx";
import { downloadStoredFile } from "../files/file-actions.ts";
import { issueSnapshot } from "../issue-state.ts";
import { stepsOfTree, treeOf } from "../library/workflow-tree.ts";
import { PanelDetail } from "./PanelDetail.tsx";
import type { PanelItem } from "./panel-item.ts";

type DetailItem = Exclude<PanelItem, { kind: "artifact" }>;

type Read = Readonly<{
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}>;

type FrameProps = Readonly<{
  title: string;
  onBack: () => void;
  fullPage: Readonly<{ href: string; newTab?: boolean }>;
  onDownload?: () => void;
  read: Read;
  children: () => ReactNode;
}>;

function ItemFrame(
  { title, onBack, fullPage, onDownload, read, children }: FrameProps,
) {
  const { translate: t } = useI18n();
  const body = read.isError
    ? failureStatus(read.error) === 404
      ? (
        <NothingHereState
          size="panel"
          data-ui-region="panel-item-not-found"
          title={t("tasks.tools.item.notFound.title")}
          description={t("tasks.tools.item.notFound.body")}
        />
      )
      : (
        <LoadFailedState
          size="panel"
          data-ui-region="panel-item-error"
          title={t("tasks.tools.item.error.title")}
          description={t("tasks.tools.item.error.body")}
          action={{
            label: t("tasks.tools.retry"),
            onClick: () => void read.refetch(),
          }}
        />
      )
    : read.isPending
    ? <LoadingRows label={t("tasks.tools.item.loading")} />
    : children();
  return (
    <PanelDetail
      title={title}
      onBack={onBack}
      fullPage={fullPage}
      {...(onDownload === undefined || read.isPending || read.isError
        ? {}
        : { onDownload })}
    >
      <div
        data-ui-region="panel-item-body"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {body}
      </div>
    </PanelDetail>
  );
}

function useDate() {
  const { locale, timeZone } = useI18n();
  return (value: string) =>
    formatDate(new Date(value), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
}

function FileItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const found = useQuery(storageFileAtVersionQueryOptions(api, scope, id));
  const target = found.data;
  const past = target !== undefined && !target.isCurrent;
  const versions = useInfiniteQuery({
    ...storageFileVersionsQueryOptions(api, scope, target?.file.id ?? ""),
    enabled: past && scope.organizationId !== null,
  });
  const rows = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const version = target === undefined
    ? undefined
    : rows.find((row) => row.revision === target.revision);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = versions;
  useEffect(() => {
    if (past && version === undefined && hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [past, version, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const waitingForVersion = past && version === undefined &&
    (versions.isPending || hasNextPage);
  const read: Read = {
    isPending: found.isPending || waitingForVersion,
    isError: found.isError || (past && versions.isError),
    error: found.error ?? versions.error,
    refetch: () => {
      void found.refetch();
      if (past) void versions.refetch();
    },
  };
  const removed = target === undefined
    ? true
    : (version?.contentRemoved ?? target.file.contentRemoved);
  const organizationId = scope.organizationId;
  return (
    <ItemFrame
      title={target?.file.name ?? t("tasks.tools.item.label.file")}
      onBack={onBack}
      fullPage={{ href: `/files/versions/${encodeURIComponent(id)}` }}
      read={read}
      {...(target === undefined || removed || organizationId === null ? {} : {
        onDownload: () =>
          void downloadStoredFile(
            api,
            organizationId,
            target.file,
            target.isCurrent ? undefined : target.revision,
            version?.mediaType ?? target.file.mediaType,
          ),
      })}
    >
      {() =>
        target === undefined
          ? null
          : past && version === undefined
          ? (
            <NothingHereState
              size="panel"
              data-ui-region="panel-item-not-found"
              title={t("tasks.tools.item.notFound.title")}
              description={t("tasks.tools.item.notFound.body")}
            />
          )
          : (
            <div data-ui-region="panel-file" className="flex flex-col gap-2">
              <MutedLine>
                {t("tasks.tools.item.file.version", {
                  path: target.file.path,
                  version: target.revision,
                })}
              </MutedLine>
              <FilePreview file={target.file} version={version ?? null} full />
            </div>
          )}
    </ItemFrame>
  );
}

function TaskItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const date = useDate();
  const task = useQuery(taskQueryOptions(api, scope, id));
  const repositoryId = task.data?.repositoryId ?? null;
  const repository = useQuery({
    ...repositoryQueryOptions(api, scope, repositoryId ?? ""),
    enabled: repositoryId !== null && scope.organizationId !== null,
  });
  return (
    <ItemFrame
      title={task.data?.title || t("tasks.tools.item.label.task")}
      onBack={onBack}
      fullPage={{ href: `/tasks/${encodeURIComponent(id)}` }}
      read={task}
    >
      {() =>
        task.data === undefined
          ? null
          : (
            <DescriptionList data-ui-region="panel-task">
              <DescriptionItem
                title={t("tasks.tools.item.status")}
                description={
                  <Badge variant="outline">
                    {t(
                      task.data.stopped
                        ? "tasks.list.status.stopped"
                        : `tasks.list.status.${task.data.status}`,
                    )}
                  </Badge>
                }
              />
              <DescriptionItem
                title={t("tasks.tools.item.repository")}
                description={repositoryId === null
                  ? t("tasks.tools.item.noRepository")
                  : repository.data === undefined
                  ? t("tasks.tools.item.loading")
                  : `${repository.data.owner}/${repository.data.name}`}
              />
              <DescriptionItem
                title={t("tasks.tools.item.updated")}
                description={date(task.data.updatedAt)}
              />
            </DescriptionList>
          )}
    </ItemFrame>
  );
}

function WorkflowItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const workflow = useQuery(workflowQueryOptions(api, scope, id));
  const versions = useQuery(workflowVersionsQueryOptions(api, scope, id));
  const read: Read = {
    isPending: workflow.isPending || versions.isPending,
    isError: workflow.isError || versions.isError,
    error: workflow.error ?? versions.error,
    refetch: () => {
      void workflow.refetch();
      void versions.refetch();
    },
  };
  const items = versions.data?.items ?? [];
  const active =
    items.find((version) => version.id === workflow.data?.activeVersionId) ??
      items[0];
  const steps = active === undefined
    ? []
    : stepsOfTree(treeOf(active.normalizedSpec));
  return (
    <ItemFrame
      title={workflow.data?.name || t("tasks.tools.item.label.workflow")}
      onBack={onBack}
      fullPage={{
        href: `/library/workflows/${encodeURIComponent(id)}/edit`,
        newTab: true,
      }}
      read={read}
    >
      {() =>
        workflow.data === undefined ? null : (
          <div
            data-ui-region="panel-workflow"
            className="flex flex-col gap-3"
          >
            <MutedLine>
              {workflow.data.description ||
                t("tasks.tools.item.noDescription")}
            </MutedLine>
            <h4 className="text-sm font-medium">
              {t("tasks.tools.item.steps")}
            </h4>
            {steps.length === 0
              ? <MutedLine>{t("tasks.tools.item.noSteps")}</MutedLine>
              : (
                <DescriptionList data-ui-region="panel-workflow-steps">
                  {steps.map((step, index) => (
                    <DescriptionItem
                      key={step.id}
                      initial={String(index + 1)}
                      title={step.name || step.uses || step.id}
                      {...(step.description === undefined
                        ? {}
                        : { description: step.description })}
                    />
                  ))}
                </DescriptionList>
              )}
          </div>
        )}
    </ItemFrame>
  );
}

function MachineItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const machine = useQuery(workerQueryOptions(api, scope, id));
  const agents = useQuery(workerAgentsListQueryOptions(api, scope, id));
  const agentNames = (agents.data?.items ?? []).map((agent) =>
    agent.displayName
  );
  return (
    <ItemFrame
      title={machine.data?.name || t("tasks.tools.item.label.machine")}
      onBack={onBack}
      fullPage={{ href: `/machines/${encodeURIComponent(id)}` }}
      read={machine}
    >
      {() =>
        machine.data === undefined
          ? null
          : (
            <DescriptionList data-ui-region="panel-machine">
              <DescriptionItem
                title={t("tasks.tools.item.state")}
                description={
                  <Badge variant="outline">
                    {t(`machines.status.${machine.data.status}`)}
                  </Badge>
                }
              />
              <DescriptionItem
                title={t("tasks.tools.item.host")}
                description={`${machine.data.os} · ${machine.data.architecture}`}
              />
              <DescriptionItem
                title={t("tasks.tools.item.agents")}
                description={agents.isPending
                  ? t("tasks.tools.item.loading")
                  : agentNames.length === 0
                  ? t("tasks.tools.item.noAgents")
                  : agentNames.join(", ")}
              />
            </DescriptionList>
          )}
    </ItemFrame>
  );
}

function LibraryItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const date = useDate();
  const memory = useQuery(memoryQueryOptions(api, scope, id));
  return (
    <ItemFrame
      title={memory.data?.topic || t("tasks.tools.item.label.library")}
      onBack={onBack}
      fullPage={{
        href: `/library?tab=memory&fact=${encodeURIComponent(id)}`,
      }}
      read={memory}
    >
      {() =>
        memory.data === undefined
          ? null
          : (
            <div data-ui-region="panel-library" className="flex flex-col gap-3">
              <p className="text-sm whitespace-pre-wrap">
                {memory.data.currentRevision?.body ??
                  t("tasks.tools.item.noDescription")}
              </p>
              <DescriptionList>
                <DescriptionItem
                  title={t("tasks.tools.item.updated")}
                  description={date(memory.data.updatedAt)}
                />
              </DescriptionList>
            </div>
          )}
    </ItemFrame>
  );
}

function IssueItem(
  { id, onBack }: Readonly<{ id: string; onBack: () => void }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const ticket = useQuery(externalTicketQueryOptions(api, scope, id));
  const snapshot = ticket.data === undefined
    ? null
    : issueSnapshot(ticket.data);
  return (
    <ItemFrame
      title={snapshot?.title || t("tasks.tools.item.label.issue")}
      onBack={onBack}
      fullPage={{ href: `/tasks/issues/${encodeURIComponent(id)}` }}
      read={ticket}
    >
      {() =>
        snapshot === null
          ? null
          : (
            <DescriptionList data-ui-region="panel-issue">
              <DescriptionItem
                title={t("tasks.tools.item.state")}
                description={<Badge variant="outline">{snapshot.state}</Badge>}
              />
              <DescriptionItem
                title={t("tasks.tools.item.repository")}
                description={snapshot.repository ||
                  t("tasks.tools.item.noRepository")}
              />
            </DescriptionList>
          )}
    </ItemFrame>
  );
}

export function PanelItemDetail(
  { item, onBack }: Readonly<{
    item: DetailItem;
    taskId: string;
    onBack: () => void;
  }>,
) {
  switch (item.kind) {
    case "file":
      return <FileItem key={item.id} id={item.id} onBack={onBack} />;
    case "task":
      return <TaskItem key={item.id} id={item.id} onBack={onBack} />;
    case "workflow":
      return <WorkflowItem key={item.id} id={item.id} onBack={onBack} />;
    case "machine":
      return <MachineItem key={item.id} id={item.id} onBack={onBack} />;
    case "library":
      return <LibraryItem key={item.id} id={item.id} onBack={onBack} />;
    case "issue":
      return <IssueItem key={item.id} id={item.id} onBack={onBack} />;
  }
}
