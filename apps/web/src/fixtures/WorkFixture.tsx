import { useState } from "react";
import * as UI from "@bakery/ui";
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
  state: UI.TaskListState,
  time: string,
  tone?: UI.TaskListTone,
): UI.TaskListItem => ({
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

const groups: readonly UI.TaskListGroup[] = [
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

/**
 * Paper HU-0 task data through the production `TaskSessionView` composition:
 * the run timeline and artifact card in the main column, ArtifactPane in the
 * inspector. Only the user's brief is shown; planning conversation, revisions,
 * comments and approval are not shown yet.
 */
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
      actions={<UI.StatusDot tone="information">Planning</UI.StatusDot>}
      messages={[{
        id: "brief",
        author: t("tasks.session.brief"),
        time: "10:21",
        body: brief,
      }]}
      aside={
        <UI.ArtifactPane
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
          preview={<UI.CodeBlock code={brief} />}
        />
      }
    >
      <UI.Heading level="section">{t("tasks.run.heading")}</UI.Heading>
      <UI.RunTimeline
        label={t("tasks.run.timeline")}
        events={[
          {
            id: "s1",
            title: "Select the repository",
            description:
              "Choose a GitHub repository and confirm the default branch.",
            status: "complete",
          },
          {
            id: "s2",
            title: "Verify the environment",
            description:
              "Check the assigned worker, required tools, and repository profile before dispatch.",
            status: "complete",
          },
          {
            id: "s3",
            title: "Queue the first task",
            description:
              "Keep the task queued until every required readiness check passes.",
            status: "active",
          },
        ]}
      />
      <UI.ArtifactPreview
        href="#task-brief"
        title="Repository onboarding · Task brief"
        meta="Paper fixture · User task brief"
      />
    </TaskSessionView>
  );
}
