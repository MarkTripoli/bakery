import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import { StepItem, StepList } from "@/components/ui/step-list";
import type {
  TaskListGroup,
  TaskListItem,
  TaskListState,
  TaskListTone,
} from "@/components/task-list/task-list";
import { ArtifactPane } from "../pages/task-artifact-pane-view.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { TaskListScreen } from "../pages/TasksPage.tsx";
import type { WorkView } from "../pages/work-address.ts";
import { TaskSessionView } from "../pages/task-session-view.tsx";

const row = (
  id: string,
  title: string,
  repository: string,
  startedBy: string,
  status: string,
  state: TaskListState,
  time: string,
  tone?: TaskListTone,
): TaskListItem => ({
  id,
  href: `/tasks/${id}`,
  title,
  repository,
  startedBy,
  status,
  state,
  tone,
  time,
  dateTime: "2026-01-02T10:00:00.000Z",
});

const groups: readonly TaskListGroup[] = [
  {
    id: "needs_you",
    title: "Needs you",
    count: "2",
    items: [
      row(
        "bkry-104",
        "Add repository onboarding",
        "example/bakery",
        "Started by you",
        "Needs your answer",
        "waiting",
        "2m ago",
        "attention",
      ),
      row(
        "web-041",
        "Confirm error tracking provider",
        "example/web",
        "Priya Nair",
        "Failed",
        "failed",
        "40m ago",
        "danger",
      ),
    ],
  },
  {
    id: "working",
    title: "Working",
    count: "2",
    items: [
      row(
        "bkry-098",
        "Scope repository permissions",
        "example/bakery",
        "Started by you",
        "Working",
        "running",
        "3m ago",
      ),
      row(
        "api-017",
        "Add retries to the payment webhook",
        "example/payments",
        "Marcus Lee",
        "Waiting for a free machine",
        "queued",
        "1m ago",
      ),
    ],
  },
  {
    id: "done",
    title: "Done",
    count: "1",
    items: [
      row(
        "bkry-087",
        "Add a notes line to the README",
        "example/bakery",
        "Started by you",
        "Done",
        "done",
        "1h ago",
      ),
    ],
  },
];

export function WorkQueueFixture() {
  const [view, setView] = useState<WorkView | "all">("all");
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState("");
  return (
    <TaskListScreen
      groups={groups.filter((group) => view === "all" || group.id === view)}
      onOpen={(event) => event.preventDefault()}
      toolbar={{
        search,
        onSearch: setSearch,
        view,
        onView: setView,
        mine,
        onMine: setMine,
        onRepository: () => undefined,
        repositories: [],
        counts: { needs_you: "2", working: "2" },
      }}
    />
  );
}

export function WorkSessionFixture() {
  const { translate: t } = useI18n();
  const [version, setVersion] = useState("");
  const brief =
    "Let’s make onboarding a repository feel straightforward. I want to choose the repository, check the worker toolchain, and see what still needs setup.";
  return (
    <TaskSessionView
      title="Repository onboarding"
      state="ready"
      layout={useShellViewport() === "phone" ? "sheet" : "rail"}
      breadcrumbs={[{ label: "Bakery" }, { label: "BKRY-104" }]}
      actions={<Badge variant="secondary">Planning</Badge>}
      messages={[{
        id: "brief",
        author: t("tasks.session.brief"),
        time: "10:21",
        body: brief,
      }]}
      aside={
        <ArtifactPane
          label={t("tasks.artifactPane.label")}
          title="Repository onboarding · Task brief"
          labels={{
            paneTitle: t("tasks.artifactPane.label"),
            versionSelect: t("tasks.artifactPane.versionSelect"),
            preview: t("tasks.artifactPane.preview"),
            truncated: t("tasks.artifactPane.truncated"),
            unavailable: t("tasks.artifactPane.unavailable"),
            loading: t("tasks.artifactPane.loading"),
            empty: t("tasks.artifactPane.empty"),
            error: t("tasks.artifactPane.error"),
            forbidden: t("tasks.artifactPane.forbidden"),
            offline: t("tasks.artifactPane.offline"),
            reconnecting: t("tasks.artifactPane.reconnecting"),
            download: t("tasks.artifactPane.download"),
            open: t("tasks.artifactPane.open"),
          }}
          versions={[]}
          version={version}
          onVersionChange={setVersion}
          preview={
            <CodeBlock
              className="whitespace-pre-wrap break-words"
              code={brief}
            />
          }
        />
      }
    >
      <h2 className="text-lg font-semibold">{t("tasks.run.heading")}</h2>
      <StepList label={t("tasks.run.timeline")}>
        <StepItem
          status="done"
          statusLabel="Done"
          title="Select the repository"
          summary="Choose a GitHub repository and confirm the default branch."
        />
        <StepItem
          status="done"
          statusLabel="Done"
          title="Verify the environment"
          summary="Check the assigned worker, required tools, and repository profile before dispatch."
        />
        <StepItem
          status="running"
          statusLabel="In progress"
          title="Queue the first task"
          summary="Keep the task queued until every required readiness check passes."
        />
      </StepList>
      <Card className="gap-1 px-4 py-4 text-sm">
        <a
          className="font-medium underline-offset-4 hover:underline"
          href="#task-brief"
        >
          Repository onboarding · Task brief
        </a>
        <p className="m-0 text-xs text-muted-foreground">
          Paper fixture · User task brief
        </p>
      </Card>
    </TaskSessionView>
  );
}
